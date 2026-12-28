//! `SshTransport`: what the SSH connection runs over.

use std::pin::Pin;
use std::task::{Context, Poll};

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;

use crate::error::{Error, Result};

pub use crate::tunnel::{BoxedDuplex, Duplex, SocksAuth, TransportSpec, http_connect, socks5_connect, split_host_port};

/// Connects with `TCP_NODELAY` set.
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
            auth,
        } => {
            let mut s = tcp_connect(proxy_host, *proxy_port).await?;
            socks5_connect(&mut s, target_host, *target_port, auth.as_ref()).await?;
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

/// A proxy command's stdout/stdin as one duplex stream; the process is killed on drop.
pub struct ChildIo {
    stdout: tokio::process::ChildStdout,
    stdin: tokio::process::ChildStdin,
    _child: tokio::process::Child,
}

impl ChildIo {
    /// Starts a proxy command with piped stdio; its stderr is inherited. No shell is involved.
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
