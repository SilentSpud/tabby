//! SFTP over an SSH session channel (`SFTP`, `SFTPFile`, `SFTPMetadata` of the npm API).

use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};

use russh::client::Msg;
use russh::{Channel, ChannelMsg};
use russh_sftp::client::fs::{File, Metadata};
use russh_sftp::client::{Config, SftpSession};
use russh_sftp::protocol::{FileType, OpenFlags};
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt, ReadBuf};

use crate::error::{Error, Result};

/// `SFTPFileType` of the npm API.
pub const TYPE_DIRECTORY: u8 = 0;
/// `SFTPFileType` of a regular file.
pub const TYPE_FILE: u8 = 1;
/// `SFTPFileType` of a symlink.
pub const TYPE_SYMLINK: u8 = 2;
/// `SFTPFileType` of anything else.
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

/// SSH channel window of every channel of a connection. russh's 2 MiB default held SFTP downloads
/// to ~40 MB/s on a 20 ms link; russh grants window as data arrives, so this bounds no buffer.
pub const CHANNEL_WINDOW: u32 = 8 << 20;

/// Requests kept in flight per open file. russh-sftp pipelines them and hands the data back in
/// file order; reads are as long as the server allows (255 KiB on OpenSSH), writes 32 KiB.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pub reads: usize,
    pub writes: usize,
}

impl Default for Window {
    /// 8 MiB of reads to match [`CHANNEL_WINDOW`]; 64 writes is OpenSSH's `sftp -R` default.
    fn default() -> Self {
        Self { reads: 32, writes: 64 }
    }
}

/// russh-sftp settings for a request window; at least one request each way.
pub fn session_config(window: Window) -> Config {
    Config {
        max_concurrent_reads: window.reads.max(1),
        max_concurrent_writes: window.writes.max(1),
        ..Config::default()
    }
}

/// One entry of a remote directory listing.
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
    let session = SftpSession::new_with_config(stream, session_config(Window::default()))
        .await
        .map_err(Error::sftp)?;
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

/// Lists a directory, dropping (and logging) names that are not a single path component.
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

/// Metadata of `path`, following symlinks.
pub async fn stat(s: &SftpSession, path: &str) -> Result<SftpMetadata> {
    Ok(SftpMetadata::from(&s.metadata(path).await?))
}

/// Metadata of `path` itself, not of what a symlink points to.
pub async fn lstat(s: &SftpSession, path: &str) -> Result<SftpMetadata> {
    Ok(SftpMetadata::from(&s.symlink_metadata(path).await?))
}

/// Sets permission bits, including setuid, setgid and sticky.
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
/// `offset` moves there first (to resume a download) and drops the read-ahead, so sequential
/// reads leave it out.
pub async fn read(file: &mut File, len: usize, offset: Option<u64>) -> Result<Vec<u8>> {
    if let Some(offset) = offset {
        file.seek(std::io::SeekFrom::Start(offset)).await?;
    }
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

/// Writes all of `data` at the file's current position.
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
    use super::*;
    use bytes::Bytes;
    use russh_sftp::protocol::{Data, Handle, Packet, StatusCode, Version};
    use std::sync::Mutex;
    use tokio::io::DuplexStream;
    use tokio::sync::mpsc;

    /// Bytes a fake server returns per read, so a file takes many requests.
    const SERVED: usize = 4096;

    #[derive(Default)]
    struct Remote {
        content: Vec<u8>,
        /// Most replies the server held at once, i.e. requests the client had in flight.
        max_batch: usize,
    }

    /// An SFTP server over an in-memory pipe that holds read and write replies and sends each
    /// batch in reverse, the way replies from a busy server can overtake each other.
    fn fake_server(stream: DuplexStream, remote: Arc<Mutex<Remote>>) {
        let (mut rd, mut wr) = tokio::io::split(stream);
        let (tx, mut rx) = mpsc::unbounded_channel::<Packet>();
        tokio::spawn(async move {
            while let Ok(len) = rd.read_u32().await {
                let mut buf = vec![0; len as usize];
                if rd.read_exact(&mut buf).await.is_err() {
                    break;
                }
                let Ok(packet) = Packet::try_from(&mut Bytes::from(buf)) else { break };
                if tx.send(packet).is_err() {
                    break;
                }
            }
        });
        tokio::spawn(async move {
            let mut held = Vec::<Packet>::new();
            let mut handles = 0u32;
            loop {
                let packet = tokio::select! {
                    p = rx.recv() => match p { Some(p) => p, None => break },
                    _ = tokio::time::sleep(std::time::Duration::from_millis(2)), if !held.is_empty() => {
                        {
                            let mut r = remote.lock().unwrap();
                            r.max_batch = r.max_batch.max(held.len());
                        }
                        for p in held.drain(..).rev() {
                            let bytes = Bytes::try_from(p).unwrap();
                            if wr.write_all(&bytes).await.is_err() {
                                return;
                            }
                        }
                        continue;
                    }
                };
                let ok = |id| Packet::status(id, StatusCode::Ok, "", "en-US");
                let reply = match packet {
                    Packet::Init(_) => Packet::Version(Version::new()),
                    Packet::Open(o) => {
                        handles += 1;
                        Packet::Handle(Handle {
                            id: o.id,
                            handle: format!("h{handles}").as_bytes().into(),
                        })
                    }
                    Packet::Close(c) => ok(c.id),
                    Packet::Read(r) => {
                        let state = remote.lock().unwrap();
                        let content = &state.content;
                        let start = r.offset as usize;
                        held.push(if start >= content.len() {
                            Packet::error(r.id, StatusCode::Eof)
                        } else {
                            let end = content.len().min(start + (r.len as usize).min(SERVED));
                            Packet::Data(Data { id: r.id, data: content[start..end].to_vec() })
                        });
                        continue;
                    }
                    Packet::Write(w) => {
                        let mut state = remote.lock().unwrap();
                        let content = &mut state.content;
                        let end = w.offset as usize + w.data.len();
                        if content.len() < end {
                            content.resize(end, 0);
                        }
                        content[w.offset as usize..end].copy_from_slice(&w.data);
                        held.push(ok(w.id));
                        continue;
                    }
                    other => Packet::error(other.get_request_id(), StatusCode::OpUnsupported),
                };
                if wr.write_all(&Bytes::try_from(reply).unwrap()).await.is_err() {
                    return;
                }
            }
        });
    }

    async fn connect(content: Vec<u8>) -> (SftpSession, Arc<Mutex<Remote>>) {
        let (client, server) = tokio::io::duplex(1 << 20);
        let remote = Arc::new(Mutex::new(Remote { content, max_batch: 0 }));
        fake_server(server, remote.clone());
        let window = Window { reads: 8, writes: 8 };
        let s = SftpSession::new_with_config(client, session_config(window)).await.unwrap();
        (s, remote)
    }

    fn pattern(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 % 251) as u8).collect()
    }

    const READ: u32 = 1;
    const WRITE_CREATE: u32 = 2 | 8;

    #[tokio::test]
    async fn pipelined_reads_come_back_in_file_order() {
        let data = pattern(300_000);
        let (s, remote) = connect(data.clone()).await;
        let mut f = open(&s, "/f", READ, None).await.unwrap();
        let mut back = Vec::new();
        loop {
            let chunk = read(&mut f, 50_001, None).await.unwrap();
            if chunk.is_empty() {
                break;
            }
            back.extend(chunk);
        }
        assert_eq!(back, data);
        assert!(remote.lock().unwrap().max_batch > 1, "reads were not pipelined");
    }

    #[tokio::test]
    async fn reads_from_an_offset() {
        let data = pattern(100_000);
        let (s, _) = connect(data.clone()).await;
        let mut f = open(&s, "/f", READ, None).await.unwrap();
        // Jump around mid-stream too, with read-ahead outstanding.
        for offset in [0, 1, 4095, 4096, 77_777, 99_999, 100_000, 150_000, 5] {
            let got = read(&mut f, 10_000, Some(offset)).await.unwrap();
            let o = (offset as usize).min(data.len());
            assert_eq!(got, data[o..data.len().min(o + 10_000)], "offset {offset}");
        }
        // Without an offset reading carries on where the last one stopped.
        assert_eq!(read(&mut f, 100, None).await.unwrap(), data[10_005..10_105]);
    }

    #[tokio::test]
    async fn pipelined_writes_land_in_order() {
        let data = pattern(500_000);
        let (s, remote) = connect(Vec::new()).await;
        let mut f = open(&s, "/f", WRITE_CREATE, None).await.unwrap();
        for chunk in data.chunks(70_000) {
            write_all(&mut f, chunk).await.unwrap();
        }
        f.shutdown().await.unwrap();
        let r = remote.lock().unwrap();
        assert!(r.content == data, "content differs");
        assert!(r.max_batch > 1, "writes were not pipelined");
    }

    #[tokio::test]
    async fn closing_with_reads_in_flight_leaves_the_session_usable() {
        let data = pattern(200_000);
        let (s, _) = connect(data.clone()).await;
        // Dropped, and closed, with read-ahead still unanswered: the late replies are ignored.
        let mut f = open(&s, "/f", READ, None).await.unwrap();
        read(&mut f, 10_000, None).await.unwrap();
        drop(f);
        let mut f = open(&s, "/f", READ, None).await.unwrap();
        read(&mut f, 10_000, None).await.unwrap();
        f.shutdown().await.unwrap();

        let mut f = open(&s, "/f", READ, None).await.unwrap();
        assert_eq!(read(&mut f, 200_000, None).await.unwrap(), data);
    }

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
