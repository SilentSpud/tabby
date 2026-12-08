//! TCP streams for telnet, SSH port forwards, X11 and SOCKS dynamic forwards.
//!
//! * `tcp_connect` opens a TCP (or, on Unix, a Unix-domain) socket as a stream (CONTRACTS.md §2.1).
//! * `tcp_listen` binds a listener. Each incoming connection is announced on `onConnection` as
//!   `{event:"connection", data:{pendingId, remoteAddress, remotePort, targetAddress?, targetPort?}}`
//!   and becomes a stream once the frontend calls `tcp_accept({pendingId, onData, onEvent})`, or is
//!   dropped by `tcp_reject(pendingId)`. The frontend owns the channels, so Rust can't create the
//!   stream on its own; unclaimed connections are dropped after [`PENDING_TIMEOUT`].
//! * `protocol: "socks5"` makes the listener a SOCKS5 server (no auth, CONNECT): the handshake runs
//!   here and the requested destination arrives as `targetAddress`/`targetPort`. Accepting sends the
//!   success reply, rejecting the failure reply. This replaces `@luminati-io/socksv5` in
//!   `tabby-ssh/src/session/forwards.ts`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize, Serializer};
use tabby_stream::{IoOptions, StreamRegistry, StreamSink};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

mod commands;
pub mod socks;

pub use commands::command_set;

pub type StreamId = u32;

/// How long an announced connection waits for `tcp_accept`/`tcp_reject`.
pub const PENDING_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a SOCKS client may take to send its request.
pub const SOCKS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

pub type ListenerId = u32;
pub type PendingId = u32;

#[derive(Debug, thiserror::Error)]
pub enum NetError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("connection timed out")]
    Timeout,
    #[error("{0}")]
    InvalidArgs(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("{0}")]
    NotFound(String),
    #[error(transparent)]
    Stream(#[from] tabby_stream::Error),
}

impl NetError {
    pub fn kind(&self) -> &str {
        match self {
            NetError::Io(_) => "io",
            NetError::Timeout => "timeout",
            NetError::InvalidArgs(_) => "invalidArgument",
            NetError::Unsupported(_) => "unsupported",
            NetError::NotFound(_) => "notFound",
            NetError::Stream(e) => &e.kind,
        }
    }
}

impl Serialize for NetError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("NetError", 2)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectTarget {
    Tcp { host: String, port: u16 },
    /// A Unix-domain socket (X11 `/tmp/.X11-unix/X0`). Unix only.
    Unix { path: String },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub id: StreamId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_port: Option<u16>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ListenProtocol {
    #[default]
    Tcp,
    Socks5,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Listening {
    pub listener_id: ListenerId,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IncomingConnection {
    pub pending_id: PendingId,
    pub remote_address: String,
    pub remote_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_port: Option<u16>,
}

/// Events on a listener's `onConnection` channel, `{ event, data }`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum ListenerEvent {
    Connection(IncomingConnection),
    Error { message: String },
    Closed,
}

pub trait ListenerSink: Send + Sync + 'static {
    /// Returns `false` once the receiver is gone.
    fn event(&self, event: ListenerEvent) -> bool;
}

struct ListenerEntry {
    task: JoinHandle<()>,
    sink: Arc<dyn ListenerSink>,
}

struct Pending {
    listener_id: ListenerId,
    socket: TcpStream,
    socks: bool,
    expiry: Option<JoinHandle<()>>,
}

struct Inner {
    streams: StreamRegistry,
    next_listener: AtomicU32,
    next_pending: AtomicU32,
    listeners: Mutex<HashMap<ListenerId, ListenerEntry>>,
    pending: Mutex<HashMap<PendingId, Pending>>,
}

/// Network state: listeners and connections waiting to be claimed. Cheap to clone.
#[derive(Clone)]
pub struct Net(Arc<Inner>);

impl Net {
    pub fn new(streams: StreamRegistry) -> Self {
        Self(Arc::new(Inner {
            streams,
            next_listener: AtomicU32::new(1),
            next_pending: AtomicU32::new(1),
            listeners: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
        }))
    }

    pub fn streams(&self) -> &StreamRegistry {
        &self.0.streams
    }

    fn spawn<Rd, Wr>(&self, rd: Rd, wr: Wr, sink: Arc<dyn StreamSink>) -> Result<StreamId, NetError>
    where
        Rd: tokio::io::AsyncRead + Unpin + Send + 'static,
        Wr: tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        Ok(self.0.streams.spawn_io(rd, wr, sink, IoOptions::new("tcp"))?.0)
    }

    /// Connects and registers the socket as a stream.
    pub async fn connect(
        &self,
        target: ConnectTarget,
        timeout: Option<Duration>,
        sink: Arc<dyn StreamSink>,
    ) -> Result<Connected, NetError> {
        let connect = async {
            match target {
                ConnectTarget::Tcp { host, port } => {
                    if host.is_empty() {
                        return Err(NetError::InvalidArgs("host must not be empty".into()));
                    }
                    let socket = TcpStream::connect((host.as_str(), port)).await?;
                    let _ = socket.set_nodelay(true);
                    let remote = socket.peer_addr().ok();
                    let local = socket.local_addr().ok();
                    let (rd, wr) = socket.into_split();
                    Ok(Connected {
                        id: self.spawn(rd, wr, sink)?,
                        remote_address: remote.map(|a| a.ip().to_string()),
                        remote_port: remote.map(|a| a.port()),
                        local_address: local.map(|a| a.ip().to_string()),
                        local_port: local.map(|a| a.port()),
                    })
                }
                #[cfg(unix)]
                ConnectTarget::Unix { path } => {
                    let socket = tokio::net::UnixStream::connect(&path).await?;
                    let (rd, wr) = socket.into_split();
                    Ok(Connected {
                        id: self.spawn(rd, wr, sink)?,
                        remote_address: None,
                        remote_port: None,
                        local_address: None,
                        local_port: None,
                    })
                }
                #[cfg(not(unix))]
                ConnectTarget::Unix { .. } => {
                    Err(NetError::Unsupported("Unix sockets are not supported on this platform".into()))
                }
            }
        };
        match timeout {
            Some(t) => tokio::time::timeout(t, connect).await.map_err(|_| NetError::Timeout)?,
            None => connect.await,
        }
    }

    /// Binds a listener. Port 0 picks a free port, which is returned.
    pub async fn listen(
        &self,
        host: &str,
        port: u16,
        protocol: ListenProtocol,
        sink: Arc<dyn ListenerSink>,
    ) -> Result<Listening, NetError> {
        let host = if host.is_empty() { "127.0.0.1" } else { host };
        let listener = TcpListener::bind((host, port)).await?;
        let local = listener.local_addr()?;
        let id = self.0.next_listener.fetch_add(1, Ordering::Relaxed);
        let task = tokio::spawn(accept_loop(Arc::downgrade(&self.0), id, listener, protocol, sink.clone()));
        self.0.listeners.lock().unwrap().insert(id, ListenerEntry { task, sink });
        Ok(Listening { listener_id: id, host: local.ip().to_string(), port: local.port() })
    }

    /// Stops listening. Connections already accepted stay open; unclaimed ones are dropped.
    pub fn unlisten(&self, listener_id: ListenerId) -> Result<(), NetError> {
        let entry = self
            .0
            .listeners
            .lock()
            .unwrap()
            .remove(&listener_id)
            .ok_or_else(|| NetError::NotFound(format!("no listener with id {listener_id}")))?;
        entry.task.abort();
        let mut pending = self.0.pending.lock().unwrap();
        pending.retain(|_, p| {
            if p.listener_id == listener_id {
                if let Some(expiry) = p.expiry.take() {
                    expiry.abort();
                }
                false
            } else {
                true
            }
        });
        drop(pending);
        entry.sink.event(ListenerEvent::Closed);
        Ok(())
    }

    fn take_pending(&self, pending_id: PendingId) -> Result<Pending, NetError> {
        let mut pending = self
            .0
            .pending
            .lock()
            .unwrap()
            .remove(&pending_id)
            .ok_or_else(|| NetError::NotFound(format!("no pending connection with id {pending_id}")))?;
        if let Some(expiry) = pending.expiry.take() {
            expiry.abort();
        }
        Ok(pending)
    }

    /// Claims an announced connection as a stream.
    pub async fn accept(&self, pending_id: PendingId, sink: Arc<dyn StreamSink>) -> Result<StreamId, NetError> {
        let mut pending = self.take_pending(pending_id)?;
        if pending.socks {
            pending.socket.write_all(&socks::reply(socks::REPLY_SUCCEEDED)).await?;
        }
        let (rd, wr) = pending.socket.into_split();
        self.spawn(rd, wr, sink)
    }

    /// Refuses an announced connection (SOCKS clients get a "connection refused" reply).
    pub async fn reject(&self, pending_id: PendingId) -> Result<(), NetError> {
        let mut pending = self.take_pending(pending_id)?;
        if pending.socks {
            let _ = pending.socket.write_all(&socks::reply(socks::REPLY_CONNECTION_REFUSED)).await;
        }
        let _ = pending.socket.shutdown().await;
        Ok(())
    }

    pub fn listener_count(&self) -> usize {
        self.0.listeners.lock().unwrap().len()
    }

    pub fn pending_count(&self) -> usize {
        self.0.pending.lock().unwrap().len()
    }
}

async fn accept_loop(
    net: Weak<Inner>,
    listener_id: ListenerId,
    listener: TcpListener,
    protocol: ListenProtocol,
    sink: Arc<dyn ListenerSink>,
) {
    loop {
        let (socket, remote) = match listener.accept().await {
            Ok(x) => x,
            Err(e) => {
                // Per-connection failures (EMFILE, ECONNABORTED) shouldn't kill the listener.
                log::warn!("listener {listener_id}: accept failed: {e}");
                if !sink.event(ListenerEvent::Error { message: e.to_string() }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let _ = socket.set_nodelay(true);
        let net = net.clone();
        let sink = sink.clone();
        tokio::spawn(async move {
            let mut socket = socket;
            let target = match protocol {
                ListenProtocol::Tcp => None,
                ListenProtocol::Socks5 => {
                    match tokio::time::timeout(SOCKS_HANDSHAKE_TIMEOUT, socks::handshake(&mut socket)).await {
                        Ok(Ok(target)) => Some(target),
                        Ok(Err(e)) => {
                            log::info!("listener {listener_id}: SOCKS handshake from {remote} failed: {e}");
                            return;
                        }
                        Err(_) => {
                            log::info!("listener {listener_id}: SOCKS handshake from {remote} timed out");
                            return;
                        }
                    }
                }
            };
            let Some(inner) = net.upgrade() else { return };
            let pending_id = inner.next_pending.fetch_add(1, Ordering::Relaxed);
            {
                // The listener may have been closed while the handshake ran.
                if !inner.listeners.lock().unwrap().contains_key(&listener_id) {
                    return;
                }
                let expiry = {
                    let weak = Arc::downgrade(&inner);
                    tokio::spawn(async move {
                        tokio::time::sleep(PENDING_TIMEOUT).await;
                        if let Some(inner) = weak.upgrade() {
                            let _ = Net(inner).reject(pending_id).await;
                        }
                    })
                };
                inner.pending.lock().unwrap().insert(
                    pending_id,
                    Pending { listener_id, socket, socks: target.is_some(), expiry: Some(expiry) },
                );
            }
            let event = ListenerEvent::Connection(IncomingConnection {
                pending_id,
                remote_address: remote.ip().to_string(),
                remote_port: remote.port(),
                target_address: target.as_ref().map(|t| t.host.clone()),
                target_port: target.as_ref().map(|t| t.port),
            });
            if !sink.event(event) {
                let _ = Net(inner).reject(pending_id).await;
            }
        });
    }
}

#[cfg(test)]
mod tests;
