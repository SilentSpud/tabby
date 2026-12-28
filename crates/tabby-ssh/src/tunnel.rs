//! The transport pieces that need no sockets or processes: the transport spec and the proxy
//! handshakes. The browser build (crates/tabby-ssh-web) compiles this file too, and runs the
//! handshakes over a gateway connection.

use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::error::{Error, Result};

/// Any duplex byte stream an SSH session can run over.
pub trait Duplex: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Duplex for T {}

/// A transport of any kind.
pub type BoxedDuplex = Box<dyn Duplex>;

/// Mirrors the `SshTransport.new*` factories of the npm API.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TransportSpec {
    /// `SshTransport.newSocket("host:port")`
    Socket { address: String },
    /// `SshTransport.newCommand(command, args)`: a proxy command's stdin/stdout
    Command { command: String, args: Vec<String> },
    /// `SshTransport.newSshChannel(newChannel)`: a direct-tcpip channel of another
    /// connection (jump host). `channel` is the pending channel id.
    SshChannel { channel: u32 },
    /// `SshTransport.newSocksProxy(...)` (SOCKS5, optionally with RFC 1929 username/password)
    SocksProxy {
        proxy_host: String,
        proxy_port: u16,
        target_host: String,
        target_port: u16,
        #[serde(default)]
        auth: Option<SocksAuth>,
    },
    /// `SshTransport.newHttpProxy(...)` (HTTP CONNECT)
    HttpProxy {
        proxy_host: String,
        proxy_port: u16,
        target_host: String,
        target_port: u16,
    },
}

/// RFC 1929 credentials. Debug leaves the password out, since transport specs end up in logs.
#[derive(Clone, Deserialize, PartialEq, Eq)]
pub struct SocksAuth {
    pub username: String,
    pub password: String,
}

impl std::fmt::Debug for SocksAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SocksAuth")
            .field("username", &self.username)
            .finish_non_exhaustive()
    }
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

const SOCKS_NO_AUTH: u8 = 0;
const SOCKS_USER_PASS: u8 = 2;

/// SOCKS5 CONNECT (RFC 1928). With `auth`, username/password (RFC 1929) is offered beside no
/// authentication. Rejected or missing credentials fail with the `proxyAuth` kind, so the
/// frontend can forget a saved password and ask again.
pub async fn socks5_connect<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    host: &str,
    port: u16,
    auth: Option<&SocksAuth>,
) -> Result<()> {
    let proxy_err = |m: &str| Error::new("proxy", format!("SOCKS proxy: {m}"));
    let auth_err = |m: &str| Error::new("proxyAuth", format!("SOCKS proxy: {m}"));
    if auth.is_some() {
        s.write_all(&[5, 2, SOCKS_NO_AUTH, SOCKS_USER_PASS]).await?;
    } else {
        s.write_all(&[5, 1, SOCKS_NO_AUTH]).await?;
    }
    let mut hello = [0u8; 2];
    s.read_exact(&mut hello).await?;
    if hello[0] != 5 {
        return Err(proxy_err("invalid reply"));
    }
    match (hello[1], auth) {
        (SOCKS_NO_AUTH, _) => {}
        (SOCKS_USER_PASS, Some(auth)) => {
            let ulen = u8::try_from(auth.username.len())
                .ok()
                .filter(|&l| l > 0)
                .ok_or_else(|| auth_err("the username must be 1 to 255 bytes"))?;
            let plen = u8::try_from(auth.password.len())
                .ok()
                .filter(|&l| l > 0)
                .ok_or_else(|| auth_err("the password must be 1 to 255 bytes"))?;
            let mut msg = Vec::with_capacity(3 + ulen as usize + plen as usize);
            msg.push(1);
            msg.push(ulen);
            msg.extend(auth.username.as_bytes());
            msg.push(plen);
            msg.extend(auth.password.as_bytes());
            let sent = s.write_all(&msg).await;
            msg.fill(0);
            sent?;
            let mut status = [0u8; 2];
            s.read_exact(&mut status).await?;
            if status[1] != 0 {
                return Err(auth_err("username or password rejected"));
            }
        }
        // A proxy that only takes passwords answers 0xff to a bare no-auth offer
        (SOCKS_USER_PASS, None) | (0xff, None) => {
            return Err(auth_err("the proxy requires a username and password"));
        }
        _ => return Err(proxy_err("no acceptable authentication method")),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_port() {
        assert_eq!(
            split_host_port("example.com:22").unwrap(),
            ("example.com".into(), 22)
        );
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
                target_port: 22,
                auth: None,
            }
        );
        let spec: TransportSpec = serde_json::from_value(serde_json::json!({
            "kind": "socksProxy", "proxyHost": "p", "proxyPort": 1080, "targetHost": "t", "targetPort": 22,
            "auth": { "username": "u", "password": "hunter2" }
        }))
        .unwrap();
        let TransportSpec::SocksProxy {
            auth: Some(auth), ..
        } = &spec
        else {
            panic!("{spec:?}");
        };
        assert_eq!(auth.username, "u");
        assert!(!format!("{spec:?}").contains("hunter2"));
        let spec: TransportSpec =
            serde_json::from_value(serde_json::json!({"kind": "sshChannel", "channel": 4}))
                .unwrap();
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
            server
                .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 22])
                .await
                .unwrap();
            server.write_all(b"SSH-2.0-x").await.unwrap();
            server
        });
        socks5_connect(&mut client, "host.test", 22, None)
            .await
            .unwrap();
        let mut banner = [0u8; 9];
        client.read_exact(&mut banner).await.unwrap();
        assert_eq!(&banner, b"SSH-2.0-x");
        srv.await.unwrap();
    }

    #[derive(Clone, Copy)]
    enum Proxy {
        /// Takes username/password, and only `user`/`pass`
        Password,
        /// Picks a method the client never offers (GSSAPI)
        Gssapi,
    }

    /// A SOCKS5 server on a real socket. Returns the methods the client offered.
    async fn socks_server(mode: Proxy) -> (u16, tokio::task::JoinHandle<Vec<u8>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut head = [0u8; 2];
            s.read_exact(&mut head).await.unwrap();
            let mut methods = vec![0u8; head[1] as usize];
            s.read_exact(&mut methods).await.unwrap();
            match mode {
                Proxy::Gssapi => {
                    s.write_all(&[5, 1]).await.unwrap();
                    return methods;
                }
                Proxy::Password if !methods.contains(&2) => {
                    s.write_all(&[5, 0xff]).await.unwrap();
                    return methods;
                }
                Proxy::Password => s.write_all(&[5, 2]).await.unwrap(),
            }
            assert_eq!(s.read_u8().await.unwrap(), 1);
            let mut user = vec![0u8; s.read_u8().await.unwrap() as usize];
            s.read_exact(&mut user).await.unwrap();
            let mut pass = vec![0u8; s.read_u8().await.unwrap() as usize];
            s.read_exact(&mut pass).await.unwrap();
            if user != b"user" || pass != b"pass" {
                s.write_all(&[1, 1]).await.unwrap();
                return methods;
            }
            s.write_all(&[1, 0]).await.unwrap();
            let mut req = [0u8; 5];
            s.read_exact(&mut req).await.unwrap();
            let mut rest = vec![0u8; req[4] as usize + 2];
            s.read_exact(&mut rest).await.unwrap();
            s.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            s.write_all(b"SSH-2.0-x").await.unwrap();
            methods
        });
        (port, task)
    }

    fn creds(username: &str, password: &str) -> SocksAuth {
        SocksAuth {
            username: username.into(),
            password: password.into(),
        }
    }

    async fn dial(port: u16) -> tokio::net::TcpStream {
        tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn socks5_password_accepted() {
        let (port, server) = socks_server(Proxy::Password).await;
        let mut s = dial(port).await;
        socks5_connect(&mut s, "host.test", 22, Some(&creds("user", "pass")))
            .await
            .unwrap();
        let mut banner = [0u8; 9];
        s.read_exact(&mut banner).await.unwrap();
        assert_eq!(&banner, b"SSH-2.0-x");
        assert_eq!(server.await.unwrap(), [0, 2]);
    }

    #[tokio::test]
    async fn socks5_password_rejected() {
        let (port, server) = socks_server(Proxy::Password).await;
        let mut s = dial(port).await;
        let err = socks5_connect(&mut s, "host.test", 22, Some(&creds("user", "nope")))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "proxyAuth");
        assert!(!err.message.contains("nope"));
        server.await.unwrap();

        // No credentials for a proxy that requires them: the same kind, so the UI can ask
        let (port, server) = socks_server(Proxy::Password).await;
        let mut s = dial(port).await;
        let err = socks5_connect(&mut s, "host.test", 22, None)
            .await
            .unwrap_err();
        assert_eq!(err.kind, "proxyAuth");
        assert_eq!(server.await.unwrap(), [0]);
    }

    #[tokio::test]
    async fn socks5_unoffered_method() {
        let (port, server) = socks_server(Proxy::Gssapi).await;
        let mut s = dial(port).await;
        let err = socks5_connect(&mut s, "host.test", 22, Some(&creds("user", "pass")))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "proxy");
        server.await.unwrap();

        // RFC 1929 lengths are one byte
        let (port, _server) = socks_server(Proxy::Password).await;
        let mut s = dial(port).await;
        let long = "x".repeat(256);
        let err = socks5_connect(&mut s, "host.test", 22, Some(&creds("user", &long)))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "proxyAuth");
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
            server
                .write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n")
                .await
                .unwrap();
            server
        });
        let err = http_connect(&mut client, "host.test", 22)
            .await
            .unwrap_err();
        assert!(err.message.contains("403"));
    }
}
