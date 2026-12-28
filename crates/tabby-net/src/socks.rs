//! Server side of SOCKS5 (RFC 1928): no authentication, CONNECT only.

use std::net::{Ipv4Addr, Ipv6Addr};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// SOCKS protocol version.
pub const VERSION: u8 = 5;
/// Authentication method: none.
pub const METHOD_NO_AUTH: u8 = 0;
/// Method reply meaning no offered method is acceptable.
pub const METHOD_NONE_ACCEPTABLE: u8 = 0xff;
/// The only request command served.
pub const CMD_CONNECT: u8 = 1;
/// Address type: 4-byte IPv4.
pub const ATYP_IPV4: u8 = 1;
/// Address type: length-prefixed domain name.
pub const ATYP_DOMAIN: u8 = 3;
/// Address type: 16-byte IPv6.
pub const ATYP_IPV6: u8 = 4;
/// Reply code: success.
pub const REPLY_SUCCEEDED: u8 = 0;
/// Reply code: connection refused.
pub const REPLY_CONNECTION_REFUSED: u8 = 5;
/// Reply code: command not supported.
pub const REPLY_COMMAND_NOT_SUPPORTED: u8 = 7;
/// Reply code: address type not supported.
pub const REPLY_ADDRESS_NOT_SUPPORTED: u8 = 8;

/// Destination a client asked to CONNECT to; `host` may be a domain name left unresolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub host: String,
    pub port: u16,
}

fn bad(message: impl Into<String>) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, message.into())
}

/// A reply with an unspecified bound address (0.0.0.0:0), as most SOCKS servers send.
pub fn reply(code: u8) -> [u8; 10] {
    [VERSION, code, 0, ATYP_IPV4, 0, 0, 0, 0, 0, 0]
}

/// Negotiates the method and reads the CONNECT request. The final reply is left to the caller.
pub async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(socket: &mut S) -> std::io::Result<Target> {
    let mut head = [0u8; 2];
    socket.read_exact(&mut head).await?;
    if head[0] != VERSION {
        return Err(bad(format!("unsupported SOCKS version {}", head[0])));
    }
    let mut methods = vec![0u8; head[1] as usize];
    socket.read_exact(&mut methods).await?;
    if !methods.contains(&METHOD_NO_AUTH) {
        socket.write_all(&[VERSION, METHOD_NONE_ACCEPTABLE]).await?;
        return Err(bad("client does not offer the no-authentication method"));
    }
    socket.write_all(&[VERSION, METHOD_NO_AUTH]).await?;

    let mut request = [0u8; 4];
    socket.read_exact(&mut request).await?;
    if request[0] != VERSION {
        return Err(bad(format!("unsupported SOCKS version {}", request[0])));
    }
    let host = match request[3] {
        ATYP_IPV4 => {
            let mut ip = [0u8; 4];
            socket.read_exact(&mut ip).await?;
            Ipv4Addr::from(ip).to_string()
        }
        ATYP_IPV6 => {
            let mut ip = [0u8; 16];
            socket.read_exact(&mut ip).await?;
            Ipv6Addr::from(ip).to_string()
        }
        ATYP_DOMAIN => {
            let len = socket.read_u8().await? as usize;
            let mut name = vec![0u8; len];
            socket.read_exact(&mut name).await?;
            String::from_utf8(name).map_err(|_| bad("domain name is not UTF-8"))?
        }
        other => {
            socket.write_all(&reply(REPLY_ADDRESS_NOT_SUPPORTED)).await?;
            return Err(bad(format!("unsupported address type {other}")));
        }
    };
    let port = socket.read_u16().await?;
    if request[1] != CMD_CONNECT {
        socket.write_all(&reply(REPLY_COMMAND_NOT_SUPPORTED)).await?;
        return Err(bad(format!("unsupported SOCKS command {}", request[1])));
    }
    Ok(Target { host, port })
}
