//! Port forwarding helpers that keep forwarded bytes inside Rust.
//!
//! These replace the Node `net` / `socksv5` code in tabby-ssh's `forwards.ts`,
//! `x11.ts` and the agent-forwarding bridge, which cannot run in a webview:
//! - [`BridgeTarget`]: pipe a pending SSH channel (remote forward, X11, agent
//!   forward) to a local TCP port, Unix socket or SSH agent;
//! - [`ForwardKind`]: a local listener (`-L`) or SOCKS5 proxy (`-D`) that opens a
//!   direct-tcpip channel per connection.
//!
//! Orchestration (which target, accept or reject, logging) stays in TypeScript.

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::agent::AgentSpec;
use crate::error::{Error, Result};
use crate::transport::{BoxedDuplex, tcp_connect};

/// Where a channel the server opened gets piped to.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BridgeTarget {
    Tcp { host: String, port: u16 },
    /// Unix socket path (e.g. `/tmp/.X11-unix/X0`)
    Unix { path: String },
    /// The local SSH agent (agent forwarding)
    Agent { agent: AgentSpec },
}

/// Opens the local end of a bridge.
pub async fn connect_target(target: &BridgeTarget) -> Result<BoxedDuplex> {
    match target {
        BridgeTarget::Tcp { host, port } => Ok(Box::new(tcp_connect(host, *port).await?)),
        BridgeTarget::Unix { path } => {
            #[cfg(unix)]
            {
                let s = tokio::net::UnixStream::connect(path)
                    .await
                    .map_err(|e| Error::new("io", format!("Could not connect to {path}: {e}")))?;
                Ok(Box::new(s))
            }
            #[cfg(not(unix))]
            {
                let _ = path;
                Err(Error::new("unsupported", "Unix sockets are not supported on this platform"))
            }
        }
        BridgeTarget::Agent { agent } => crate::agent::connect(agent).await,
    }
}

/// Copies both ways until both sides are done, propagating half-closes.
pub async fn pipe<A, B>(mut a: A, mut b: B)
where
    A: AsyncRead + AsyncWrite + Unpin,
    B: AsyncRead + AsyncWrite + Unpin,
{
    if let Err(e) = tokio::io::copy_bidirectional(&mut a, &mut b).await {
        log::debug!("forwarded connection ended: {e}");
    }
    let _ = a.shutdown().await;
    let _ = b.shutdown().await;
}

/// Counts the complete messages of the agent protocol (a u32 length, then the body).
#[derive(Default)]
struct AgentFrames {
    header: [u8; 4],
    header_len: usize,
    body_left: usize,
    complete: u64,
}

impl AgentFrames {
    fn feed(&mut self, mut data: &[u8]) {
        while !data.is_empty() {
            if self.body_left > 0 {
                let n = self.body_left.min(data.len());
                self.body_left -= n;
                data = &data[n..];
                if self.body_left == 0 {
                    self.complete += 1;
                }
            } else {
                self.header[self.header_len] = data[0];
                self.header_len += 1;
                data = &data[1..];
                if self.header_len == 4 {
                    self.header_len = 0;
                    self.body_left = u32::from_be_bytes(self.header) as usize;
                    if self.body_left == 0 {
                        self.complete += 1;
                    }
                }
            }
        }
    }
}

/// [`pipe`] for an agent-forwarding channel. The remote's EOF can't be passed on as a
/// half-close (named pipes and Pageant have none, and agents keep the connection open), so
/// both sides close once the remote is done and every request it sent has been answered.
pub async fn pipe_agent<C, A>(channel: C, agent: A)
where
    C: AsyncRead + AsyncWrite + Unpin,
    A: AsyncRead + AsyncWrite + Unpin,
{
    let (mut channel_rx, mut channel_tx) = tokio::io::split(channel);
    let (mut agent_rx, mut agent_tx) = tokio::io::split(agent);
    let (mut requests, mut responses) = (AgentFrames::default(), AgentFrames::default());
    let (mut request_buf, mut response_buf) = (vec![0u8; 16384], vec![0u8; 16384]);
    let mut remote_done = false;
    while !(remote_done && responses.complete >= requests.complete) {
        tokio::select! {
            r = channel_rx.read(&mut request_buf), if !remote_done => match r {
                Ok(0) | Err(_) => remote_done = true,
                Ok(n) => {
                    requests.feed(&request_buf[..n]);
                    if agent_tx.write_all(&request_buf[..n]).await.is_err() {
                        break;
                    }
                }
            },
            r = agent_rx.read(&mut response_buf) => match r {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    responses.feed(&response_buf[..n]);
                    if channel_tx.write_all(&response_buf[..n]).await.is_err() {
                        break;
                    }
                }
            },
        }
    }
    let _ = channel_tx.shutdown().await;
    let _ = agent_tx.shutdown().await;
}

/// What a local forwarding listener does with each connection.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ForwardKind {
    /// `-L bindHost:bindPort:targetHost:targetPort`
    Local { target_host: String, target_port: u16 },
    /// `-D bindHost:bindPort` (SOCKS5, no authentication)
    Dynamic,
}

/// Result of `ssh_forward_local`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForwardStarted {
    pub forward_id: u32,
    /// The bound port (useful when binding port 0)
    pub port: u16,
}

/// Server side of a SOCKS5 CONNECT handshake. Returns the requested target; the
/// caller answers with [`socks5_reply`] once it knows whether it can connect.
pub async fn socks5_accept<S: AsyncRead + AsyncWrite + Unpin>(s: &mut S) -> Result<(String, u16)> {
    let bad = |m: &str| Error::new("proxy", format!("SOCKS client: {m}"));
    let mut head = [0u8; 2];
    s.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Err(bad("only SOCKS5 is supported"));
    }
    let mut methods = vec![0u8; head[1] as usize];
    s.read_exact(&mut methods).await?;
    if !methods.contains(&0) {
        s.write_all(&[5, 0xff]).await?;
        return Err(bad("client requires authentication"));
    }
    s.write_all(&[5, 0]).await?;
    let mut req = [0u8; 4];
    s.read_exact(&mut req).await?;
    if req[0] != 5 {
        return Err(bad("invalid request"));
    }
    let host = match req[3] {
        1 => {
            let mut ip = [0u8; 4];
            s.read_exact(&mut ip).await?;
            std::net::Ipv4Addr::from(ip).to_string()
        }
        4 => {
            let mut ip = [0u8; 16];
            s.read_exact(&mut ip).await?;
            std::net::Ipv6Addr::from(ip).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            s.read_exact(&mut len).await?;
            let mut name = vec![0u8; len[0] as usize];
            s.read_exact(&mut name).await?;
            String::from_utf8_lossy(&name).to_string()
        }
        _ => {
            socks5_reply(s, 8).await?;
            return Err(bad("unsupported address type"));
        }
    };
    let mut port = [0u8; 2];
    s.read_exact(&mut port).await?;
    if req[1] != 1 {
        socks5_reply(s, 7).await?;
        return Err(bad("only CONNECT is supported"));
    }
    Ok((host, u16::from_be_bytes(port)))
}

/// `code` 0 = success, 1 = general failure, 5 = refused, 7/8 = unsupported.
pub async fn socks5_reply<S: AsyncWrite + Unpin>(s: &mut S, code: u8) -> Result<()> {
    s.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn socks5_server_handshake() {
        let (mut client, mut server) = tokio::io::duplex(1024);
        let srv = tokio::spawn(async move {
            let target = socks5_accept(&mut server).await.unwrap();
            socks5_reply(&mut server, 0).await.unwrap();
            target
        });
        crate::transport::socks5_connect(&mut client, "example.org", 8080, None)
            .await
            .unwrap();
        assert_eq!(srv.await.unwrap(), ("example.org".to_string(), 8080));

        let (mut client, mut server) = tokio::io::duplex(1024);
        tokio::spawn(async move {
            let _ = socks5_accept(&mut server).await;
            socks5_reply(&mut server, 5).await.unwrap();
        });
        assert!(
            crate::transport::socks5_connect(&mut client, "10.1.2.3", 1, None)
                .await
                .is_err()
        );
    }

    /// The bridge's end of an agent connection: like a named pipe or Pageant, it has no
    /// half-close, so the agent sees EOF only once the bridge drops it.
    struct NoHalfClose(tokio::io::DuplexStream);

    impl AsyncRead for NoHalfClose {
        fn poll_read(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::pin::Pin::new(&mut self.0).poll_read(cx, buf)
        }
    }

    impl AsyncWrite for NoHalfClose {
        fn poll_write(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
            buf: &[u8],
        ) -> std::task::Poll<std::io::Result<usize>> {
            std::pin::Pin::new(&mut self.0).poll_write(cx, buf)
        }

        fn poll_flush(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::pin::Pin::new(&mut self.0).poll_flush(cx)
        }

        fn poll_shutdown(
            self: std::pin::Pin<&mut Self>,
            _cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
    }

    /// An agent that echoes each request back as its answer, until the connection closes.
    fn fake_agent() -> (NoHalfClose, tokio::task::JoinHandle<()>) {
        let (bridge_side, mut io) = tokio::io::duplex(1024);
        let task = tokio::spawn(async move {
            let mut len = [0u8; 4];
            while io.read_exact(&mut len).await.is_ok() {
                let mut body = vec![0u8; u32::from_be_bytes(len) as usize];
                if io.read_exact(&mut body).await.is_err() {
                    break;
                }
                let mut reply = (body.len() as u32).to_be_bytes().to_vec();
                reply.extend(&body);
                if io.write_all(&reply).await.is_err() {
                    break;
                }
            }
        });
        (NoHalfClose(bridge_side), task)
    }

    async fn read_to_end(io: &mut tokio::io::DuplexStream) -> Vec<u8> {
        let mut out = Vec::new();
        tokio::time::timeout(std::time::Duration::from_secs(2), io.read_to_end(&mut out))
            .await
            .expect("the bridge never ended the channel")
            .unwrap();
        out
    }

    #[tokio::test]
    async fn agent_bridge_closes_after_the_remote_eof() {
        let (mut remote, channel) = tokio::io::duplex(1024);
        let (agent, agent_task) = fake_agent();
        let bridge = tokio::spawn(pipe_agent(channel, agent));

        remote.write_all(&[0, 0, 0, 1, 11]).await.unwrap();
        let mut reply = [0u8; 5];
        remote.read_exact(&mut reply).await.unwrap();
        assert_eq!(reply, [0, 0, 0, 1, 11]);
        remote.shutdown().await.unwrap();

        assert!(read_to_end(&mut remote).await.is_empty());
        bridge.await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(2), agent_task)
            .await
            .expect("the agent connection stayed open")
            .unwrap();
    }

    #[tokio::test]
    async fn agent_bridge_answers_requests_sent_with_the_eof() {
        let (mut remote, channel) = tokio::io::duplex(1024);
        let (agent, _) = fake_agent();
        tokio::spawn(pipe_agent(channel, agent));

        // Two requests, the second split across writes, then EOF before any reply is read.
        remote.write_all(&[0, 0, 0, 2, 1, 2, 0, 0]).await.unwrap();
        remote.write_all(&[0, 0]).await.unwrap();
        remote.shutdown().await.unwrap();

        assert_eq!(read_to_end(&mut remote).await, [0, 0, 0, 2, 1, 2, 0, 0, 0, 0]);
    }

    #[test]
    fn target_deserialization() {
        let t: BridgeTarget =
            serde_json::from_value(serde_json::json!({"kind": "tcp", "host": "h", "port": 1})).unwrap();
        assert_eq!(t, BridgeTarget::Tcp { host: "h".into(), port: 1 });
        let t: BridgeTarget = serde_json::from_value(
            serde_json::json!({"kind": "agent", "agent": {"kind": "unix-socket", "path": "/a"}}),
        )
        .unwrap();
        assert_eq!(
            t,
            BridgeTarget::Agent { agent: AgentSpec::UnixSocket { path: "/a".into() } }
        );
        let k: ForwardKind = serde_json::from_value(
            serde_json::json!({"kind": "local", "targetHost": "h", "targetPort": 2}),
        )
        .unwrap();
        assert_eq!(k, ForwardKind::Local { target_host: "h".into(), target_port: 2 });
    }
}
