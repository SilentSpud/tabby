//! SFTP over an SSH session channel (`SFTP`, `SFTPFile`, `SFTPMetadata` of the npm API).

use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};

use russh::client::Msg;
use russh::{Channel, ChannelMsg};
use russh_sftp::client::SftpSession;
use russh_sftp::client::fs::{File, Metadata};
use russh_sftp::protocol::{FileType, OpenFlags};
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};

use crate::error::{Error, Result};

/// `SFTPFileType` of the npm API.
pub const TYPE_DIRECTORY: u8 = 0;
pub const TYPE_FILE: u8 = 1;
pub const TYPE_SYMLINK: u8 = 2;
pub const TYPE_OTHER: u8 = 3;

/// `SFTPMetadata` of the npm API. Unlike the npm binding's `stat()`, every field
/// is filled in (it lost all but `type` and `size`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SftpMetadata {
    pub size: u64,
    #[serde(rename = "type")]
    pub file_type: u8,
    pub uid: Option<u32>,
    pub user: Option<String>,
    pub gid: Option<u32>,
    pub group: Option<String>,
    /// Full `st_mode`, including the file type bits.
    pub permissions: Option<u32>,
    pub atime: Option<u32>,
    pub mtime: Option<u32>,
}

impl From<&Metadata> for SftpMetadata {
    fn from(m: &Metadata) -> Self {
        Self {
            size: m.size.unwrap_or(0),
            file_type: match m.file_type() {
                FileType::Dir => TYPE_DIRECTORY,
                FileType::File => TYPE_FILE,
                FileType::Symlink => TYPE_SYMLINK,
                FileType::Other => TYPE_OTHER,
            },
            uid: m.uid,
            user: m.user.clone(),
            gid: m.gid,
            group: m.group.clone(),
            permissions: m.permissions,
            atime: m.atime,
            mtime: m.mtime,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SftpDirEntry {
    pub name: String,
    pub metadata: SftpMetadata,
}

/// A profile's SFTP server command, if it names one: blank means the `sftp` subsystem.
pub fn server_command(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|c| !c.is_empty())
}

/// Starts the SFTP client on a fresh session channel: the `sftp` subsystem, or an exec of
/// the `server` command for a server whose subsystem path is broken. That command comes from the
/// profile only. `on_closed` runs once the channel's stream ends.
pub async fn start(
    mut channel: Channel<Msg>,
    server: Option<&str>,
    on_closed: impl FnOnce() + Send + 'static,
) -> Result<SftpSession> {
    let command = server_command(server);
    match command {
        Some(c) => channel.exec(true, c).await,
        None => channel.request_subsystem(true, "sftp").await,
    }
    .map_err(Error::ssh)?;
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Success) => break,
            Some(ChannelMsg::Failure) => {
                let message = match command {
                    Some(c) => format!("Unable to run the SFTP server {c}"),
                    None => "Unable to request subsystem sftp".to_string(),
                };
                return Err(Error::new("requestFailed", message));
            }
            None | Some(ChannelMsg::Close) => {
                return Err(Error::new("closed", "Channel closed while starting SFTP"));
            }
            Some(_) => {}
        }
    }
    let stream = NotifyOnEnd {
        inner: channel.into_stream(),
        on_end: std::sync::Mutex::new(Some(Box::new(on_closed))),
        ended: AtomicBool::new(false),
    };
    let session = SftpSession::new(stream).await.map_err(Error::sftp)?;
    // Large transfers can take a while per request on slow links.
    session.set_timeout(60);
    Ok(session)
}

/// Whether a name from a directory listing names one entry of that directory. A server can
/// send anything; a name with a `/` (or `..`) would make callers that join it onto a local or
/// remote folder reach outside it.
pub fn is_plain_entry_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\0'])
}

pub async fn read_dir(s: &SftpSession, path: &str) -> Result<Vec<SftpDirEntry>> {
    Ok(s.read_dir(path)
        .await?
        .filter(|e| {
            let plain = is_plain_entry_name(&e.file_name());
            if !plain {
                log::warn!("ignoring the SFTP directory entry {:?} of {path}", e.file_name());
            }
            plain
        })
        .map(|e| SftpDirEntry {
            name: e.file_name(),
            metadata: SftpMetadata::from(&e.metadata()),
        })
        .collect())
}

pub async fn stat(s: &SftpSession, path: &str) -> Result<SftpMetadata> {
    Ok(SftpMetadata::from(&s.metadata(path).await?))
}

pub async fn lstat(s: &SftpSession, path: &str) -> Result<SftpMetadata> {
    Ok(SftpMetadata::from(&s.symlink_metadata(path).await?))
}

pub async fn chmod(s: &SftpSession, path: &str, mode: u32) -> Result<()> {
    let attrs = Metadata {
        permissions: Some(mode & 0o7777),
        ..Metadata::empty()
    };
    Ok(s.set_metadata(path, attrs).await?)
}

/// Creates `link_path` pointing at `target`.
pub async fn symlink(s: &SftpSession, target: &str, link_path: &str) -> Result<()> {
    // OpenSSH's server reads SSH_FXP_SYMLINK arguments in the reverse of the draft
    // order; russh-sftp's `symlink(path, target)` already matches what OpenSSH
    // expects for `target`, `link_path` (verified by tests/sftp.rs).
    Ok(s.symlink(target, link_path).await?)
}

/// Opens `path` with the `SSH_FXF_*` flags in `mode`. `permissions`, when given, is sent in the
/// open request's attributes, so a file it creates starts out with those permission bits (less the
/// server's umask) rather than the server default. Only the `0o777` bits are sent: an upload must
/// not create a setuid or setgid file.
pub async fn open(
    s: &SftpSession,
    path: &str,
    mode: u32,
    permissions: Option<u32>,
) -> Result<File> {
    let attrs = Metadata {
        permissions: permissions.map(|p| p & 0o777),
        ..Metadata::empty()
    };
    let flags = OpenFlags::from_bits_truncate(mode);
    Ok(s.open_with_flags_and_attributes(path, flags, attrs).await?)
}

/// Most bytes one `read` returns: `len` comes from the web view and the buffer is allocated up
/// front.
pub const MAX_READ_LEN: usize = 16 * 1024 * 1024;

/// Reads up to `len` bytes (at most [`MAX_READ_LEN`]); an empty result means end of file.
pub async fn read(file: &mut File, len: usize) -> Result<Vec<u8>> {
    let len = len.min(MAX_READ_LEN);
    let mut buf = vec![0u8; len];
    let mut filled = 0;
    while filled < len {
        let n = file.read(&mut buf[filled..]).await?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    buf.truncate(filled);
    Ok(buf)
}

pub async fn write_all(file: &mut File, data: &[u8]) -> Result<()> {
    file.write_all(data).await?;
    Ok(())
}

/// Wraps the SFTP channel stream to learn when it ends (`SFTP.closed$`).
struct NotifyOnEnd<S> {
    inner: S,
    on_end: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>>,
    ended: AtomicBool,
}

impl<S> NotifyOnEnd<S> {
    fn end(&self) {
        if !self.ended.swap(true, Ordering::SeqCst)
            && let Some(f) = self.on_end.lock().unwrap().take()
        {
            f();
        }
    }
}

impl<S> Drop for NotifyOnEnd<S> {
    fn drop(&mut self) {
        self.end();
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for NotifyOnEnd<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let r = Pin::new(&mut self.inner).poll_read(cx, buf);
        match &r {
            Poll::Ready(Ok(())) if buf.filled().len() == before && buf.remaining() > 0 => self.end(),
            Poll::Ready(Err(_)) => self.end(),
            _ => {}
        }
        r
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for NotifyOnEnd<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// An open remote file. `None` once closed.
pub type FileSlot = Arc<tokio::sync::Mutex<Option<File>>>;

#[cfg(test)]
mod tests {
    use super::{is_plain_entry_name, server_command};

    #[test]
    fn blank_server_command_means_the_subsystem() {
        for blank in [None, Some(""), Some("  \t")] {
            assert_eq!(server_command(blank), None);
        }
        assert_eq!(
            server_command(Some(" /usr/lib/openssh/sftp-server -l INFO ")),
            Some("/usr/lib/openssh/sftp-server -l INFO")
        );
    }

    #[test]
    fn listing_names_must_be_plain() {
        for ok in ["a.txt", ".bashrc", "..foo", "with space", "back\\slash", "ünï"] {
            assert!(is_plain_entry_name(ok), "{ok}");
        }
        for bad in ["", ".", "..", "../x", "a/b", "/etc/passwd", "x\0y"] {
            assert!(!is_plain_entry_name(bad), "{bad:?}");
        }
    }
}
