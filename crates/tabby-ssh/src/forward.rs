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

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BridgeTarget {
    Tcp { host: String, port: u16 },
    /// Unix socket path (e.g. `/tmp/.X11-unix/X0`)
    Unix { path: String },
    /// The local SSH agent (agent forwarding)
    Agent { agent: AgentSpec },
}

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

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ForwardKind {
    /// `-L bindHost:bindPort:targetHost:targetPort`
    Local { target_host: String, target_port: u16 },
    /// `-D bindHost:bindPort` (SOCKS5, no authentication)
    Dynamic,
}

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
