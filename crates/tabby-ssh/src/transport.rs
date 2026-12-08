//! `SshTransport`: what the SSH connection runs over.

use std::pin::Pin;
use std::task::{Context, Poll};

use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;

use crate::error::{Error, Result};

/// Any duplex byte stream an SSH session can run over.
pub trait Duplex: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Duplex for T {}

pub type BoxedDuplex = Box<dyn Duplex>;

/// Mirrors the `SshTransport.new*` factories of the npm API.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum TransportSpec {
    /// `SshTransport.newSocket("host:port")`
    Socket { address: String },
    /// `SshTransport.newCommand(command, args)`: a proxy command's stdin/stdout
    Command { command: String, args: Vec<String> },
    /// `SshTransport.newSshChannel(newChannel)`: a direct-tcpip channel of another
    /// connection (jump host). `channel` is the pending channel id.
    SshChannel { channel: u32 },
    /// `SshTransport.newSocksProxy(...)` (SOCKS5, no authentication)
    SocksProxy {
        proxy_host: String,
        proxy_port: u16,
        target_host: String,
        target_port: u16,
    },
    /// `SshTransport.newHttpProxy(...)` (HTTP CONNECT)
    HttpProxy {
        proxy_host: String,
        proxy_port: u16,
        target_host: String,
        target_port: u16,
    },
}

/// Split `host:port`, accepting `[v6]:port` and bare IPv6 with a trailing port.
pub fn split_host_port(address: &str) -> Result<(String, u16)> {
    let address = address.trim();
    let (host, port) = address
        .rsplit_once(':')
        .ok_or_else(|| Error::invalid(format!("missing port in {address:?}")))?;
    let port: u16 = port
        .parse()
        .map_err(|_| Error::invalid(format!("invalid port in {address:?}")))?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    Ok((host.to_string(), port))
}

pub async fn tcp_connect(host: &str, port: u16) -> Result<TcpStream> {
    let stream = TcpStream::connect((host, port))
        .await
        .map_err(|e| Error::new("io", format!("Could not connect to {host}:{port}: {e}")))?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

/// Opens every transport kind except `SshChannel`, which the caller resolves.
pub async fn open(spec: &TransportSpec) -> Result<BoxedDuplex> {
    match spec {
        TransportSpec::Socket { address } => {
            let (host, port) = split_host_port(address)?;
            Ok(Box::new(tcp_connect(&host, port).await?))
        }
        TransportSpec::Command { command, args } => Ok(Box::new(ChildIo::spawn(command, args)?)),
        TransportSpec::SocksProxy {
            proxy_host,
            proxy_port,
            target_host,
            target_port,
        } => {
            let mut s = tcp_connect(proxy_host, *proxy_port).await?;
            socks5_connect(&mut s, target_host, *target_port).await?;
            Ok(Box::new(s))
        }
        TransportSpec::HttpProxy {
            proxy_host,
            proxy_port,
            target_host,
            target_port,
        } => {
            let mut s = tcp_connect(proxy_host, *proxy_port).await?;
            http_connect(&mut s, target_host, *target_port).await?;
            Ok(Box::new(s))
        }
        TransportSpec::SshChannel { .. } => Err(Error::invalid(
            "ssh channel transports are resolved by the client",
        )),
    }
}

/// SOCKS5 CONNECT without authentication (RFC 1928).
pub async fn socks5_connect<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    host: &str,
    port: u16,
) -> Result<()> {
    let proxy_err = |m: &str| Error::new("proxy", format!("SOCKS proxy: {m}"));
    s.write_all(&[5, 1, 0]).await?;
    let mut hello = [0u8; 2];
    s.read_exact(&mut hello).await?;
    if hello != [5, 0] {
        return Err(proxy_err("no acceptable authentication method"));
    }
    let mut req = vec![5, 1, 0];
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => {
            req.push(1);
            req.extend(ip.octets());
        }
        Ok(std::net::IpAddr::V6(ip)) => {
            req.push(4);
            req.extend(ip.octets());
        }
        Err(_) => {
            let len = u8::try_from(host.len()).map_err(|_| proxy_err("host name too long"))?;
            req.push(3);
            req.push(len);
            req.extend(host.as_bytes());
        }
    }
    req.extend(port.to_be_bytes());
    s.write_all(&req).await?;
    let mut head = [0u8; 4];
    s.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Err(proxy_err("invalid reply"));
    }
    if head[1] != 0 {
        return Err(proxy_err(&format!("connection refused (code {})", head[1])));
    }
    let skip = match head[3] {
        1 => 4,
        4 => 16,
        3 => {
            let mut l = [0u8; 1];
            s.read_exact(&mut l).await?;
            l[0] as usize
        }
        _ => return Err(proxy_err("invalid address type")),
    } + 2;
    let mut rest = vec![0u8; skip];
    s.read_exact(&mut rest).await?;
    Ok(())
}

/// HTTP CONNECT tunnel.
pub async fn http_connect<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    host: &str,
    port: u16,
) -> Result<()> {
    let authority = if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    s.write_all(format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n\r\n").as_bytes())
        .await?;
    // Byte by byte so nothing after the header (the SSH banner) is consumed.
    let mut head = Vec::new();
    let mut b = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 16 * 1024 {
            return Err(Error::new("proxy", "HTTP proxy: response header too long"));
        }
        s.read_exact(&mut b).await?;
        head.push(b[0]);
    }
    let head = String::from_utf8_lossy(&head);
    let status = head.lines().next().unwrap_or_default();
    let code = status.split_whitespace().nth(1).unwrap_or_default();
    if !code.starts_with('2') {
        return Err(Error::new("proxy", format!("HTTP proxy: {status}")));
    }
    Ok(())
}

/// A proxy command's stdout/stdin as one duplex stream; the process is killed on drop.
pub struct ChildIo {
    stdout: tokio::process::ChildStdout,
    stdin: tokio::process::ChildStdin,
    _child: tokio::process::Child,
}

impl ChildIo {
    pub fn spawn(command: &str, args: &[String]) -> Result<Self> {
        let mut cmd = tokio::process::Command::new(command);
        cmd.args(args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::inherit())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| Error::new("io", format!("Could not start proxy command {command}: {e}")))?;
        let stdout = child.stdout.take().ok_or_else(|| Error::new("io", "no stdout"))?;
        let stdin = child.stdin.take().ok_or_else(|| Error::new("io", "no stdin"))?;
        Ok(Self {
            stdout,
            stdin,
            _child: child,
        })
    }
}

impl AsyncRead for ChildIo {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(cx, buf)
    }
}

impl AsyncWrite for ChildIo {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stdin).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_port() {
        assert_eq!(split_host_port("example.com:22").unwrap(), ("example.com".into(), 22));
        assert_eq!(split_host_port("[::1]:2222").unwrap(), ("::1".into(), 2222));
        assert_eq!(split_host_port("::1:22").unwrap(), ("::1".into(), 22));
        assert!(split_host_port("nope").is_err());
    }

    #[test]
    fn spec_deserialization() {
        let spec: TransportSpec = serde_json::from_value(serde_json::json!({
            "kind": "socksProxy", "proxyHost": "p", "proxyPort": 1080, "targetHost": "t", "targetPort": 22
        }))
        .unwrap();
        assert_eq!(
            spec,
            TransportSpec::SocksProxy {
                proxy_host: "p".into(),
                proxy_port: 1080,
                target_host: "t".into(),
                target_port: 22
            }
        );
        let spec: TransportSpec =
            serde_json::from_value(serde_json::json!({"kind": "sshChannel", "channel": 4})).unwrap();
        assert_eq!(spec, TransportSpec::SshChannel { channel: 4 });
    }

    #[tokio::test]
    async fn socks5_handshake() {
        let (mut client, mut server) = tokio::io::duplex(1024);
        let srv = tokio::spawn(async move {
            let mut hello = [0u8; 3];
            server.read_exact(&mut hello).await.unwrap();
            assert_eq!(hello, [5, 1, 0]);
            server.write_all(&[5, 0]).await.unwrap();
            let mut req = [0u8; 5 + 9 + 2];
            server.read_exact(&mut req).await.unwrap();
            assert_eq!(&req[..5], &[5, 1, 0, 3, 9]);
            assert_eq!(&req[5..14], b"host.test");
            assert_eq!(&req[14..], &22u16.to_be_bytes());
            server.write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 22]).await.unwrap();
            server.write_all(b"SSH-2.0-x").await.unwrap();
            server
        });
        socks5_connect(&mut client, "host.test", 22).await.unwrap();
        let mut banner = [0u8; 9];
        client.read_exact(&mut banner).await.unwrap();
        assert_eq!(&banner, b"SSH-2.0-x");
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn http_connect_handshake() {
        let (mut client, mut server) = tokio::io::duplex(1024);
        let srv = tokio::spawn(async move {
            let mut buf = vec![0u8; 256];
            let n = server.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.starts_with("CONNECT host.test:22 HTTP/1.1\r\n"));
            server
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\nSSH-2.0-x")
                .await
                .unwrap();
            server
        });
        http_connect(&mut client, "host.test", 22).await.unwrap();
        let mut banner = [0u8; 9];
        client.read_exact(&mut banner).await.unwrap();
        assert_eq!(&banner, b"SSH-2.0-x");
        srv.await.unwrap();

        let (mut client, mut server) = tokio::io::duplex(1024);
        tokio::spawn(async move {
            let mut buf = vec![0u8; 256];
            let _ = server.read(&mut buf).await;
            server.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").await.unwrap();
            server
        });
        let err = http_connect(&mut client, "host.test", 22).await.unwrap_err();
        assert!(err.message.contains("403"));
    }
}
