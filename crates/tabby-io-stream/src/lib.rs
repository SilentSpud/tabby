//! Minimal byte-stream registry shared by `tabby-net` and `tabby-serial`.
//!
//! This is a local stand-in for `crates/tabby-stream`, which the rust-core workstream writes in
//! parallel. It implements the stream part of CONTRACTS.md §2.1 with the smallest surface these
//! crates need, so that swapping it out later only touches this crate:
//!
//! * [`StreamRegistry::spawn`] turns any `AsyncRead + AsyncWrite` pair into a stream `id`.
//! * Output goes to a [`StreamSink`] (in the app: a raw-binary `Channel` plus a JSON event
//!   `Channel`), at most [`MAX_CHUNK`] bytes per message.
//! * Credit-based backpressure: reading pauses once more than `max_unacked` bytes are
//!   unacknowledged and resumes at or below `low_water` (the `app/lib/pty.ts` semantics).
//! * Commands (Tauri plugin `tabby-io-stream`): `stream_write`, `stream_ack`, `stream_end`,
//!   `stream_close`, `stream_resize`, `stream_kill`.
//!
//! `stream_end` (half-close of the write side) and the `{event:"end"}` event (the remote side
//! half-closed) are additions to the contract: Node `net.Socket` semantics that the SSH forward
//! bridge (`tabby-ssh/src/session/socketChannel.ts`) relies on.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};

use serde::{Serialize, Serializer};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::task::JoinHandle;

mod plugin;
pub use plugin::{ChannelSink, init, registry};

pub type StreamId = u32;

/// Largest output message.
pub const MAX_CHUNK: usize = 64 * 1024;
/// Default: pause reading once this many bytes are unacknowledged.
pub const MAX_UNACKED: usize = 4 * 1024 * 1024;
/// Default: resume reading at or below this many unacknowledged bytes.
pub const LOW_WATER: usize = 1024 * 1024;

/// Events sent on a stream's `onEvent` channel, serialized as `{ event, data }`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum StreamEvent {
    /// The process behind the stream exited (unused by sockets and serial ports).
    Exit {
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        signal: Option<String>,
    },
    Error {
        message: String,
    },
    /// The remote side will send no more data (TCP FIN). The stream stays writable.
    /// `bytes` is the total output sent before it (see [`StreamEvent::Closed`]).
    End { bytes: u64 },
    /// The stream is gone; no more events follow. `bytes` is the total output sent on the data
    /// channel: data and event channels are not ordered relative to each other (large raw
    /// messages are fetched asynchronously), so the frontend holds this event back until it has
    /// received that many bytes.
    Closed { bytes: u64 },
}

/// Where a stream's output goes.
pub trait StreamSink: Send + Sync + 'static {
    /// Delivers output. Returns `false` once the receiver is gone.
    fn data(&self, bytes: Vec<u8>) -> bool;
    /// Delivers an event. Returns `false` once the receiver is gone.
    fn event(&self, event: StreamEvent) -> bool;
}

/// Errors returned to the frontend as `{ kind, message }`.
#[derive(Debug, thiserror::Error)]
pub enum StreamError {
    #[error("no stream with id {0}")]
    NotFound(StreamId),
    #[error("stream {0} is closed for writing")]
    WriteClosed(StreamId),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    InvalidArgs(String),
}

impl StreamError {
    pub fn kind(&self) -> &'static str {
        match self {
            StreamError::NotFound(_) => "notFound",
            StreamError::WriteClosed(_) => "writeClosed",
            StreamError::Io(_) => "io",
            StreamError::InvalidArgs(_) => "invalidArgs",
        }
    }
}

impl Serialize for StreamError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("StreamError", 2)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FlowConfig {
    pub max_unacked: usize,
    pub low_water: usize,
}

impl Default for FlowConfig {
    fn default() -> Self {
        Self { max_unacked: MAX_UNACKED, low_water: LOW_WATER }
    }
}

/// Credit accounting for one stream.
struct Flow {
    unacked: AtomicUsize,
    notify: Notify,
    config: FlowConfig,
}

impl Flow {
    fn sent(&self, n: usize) {
        self.unacked.fetch_add(n, Ordering::AcqRel);
    }

    fn ack(&self, n: usize) {
        let mut current = self.unacked.load(Ordering::Acquire);
        loop {
            let next = current.saturating_sub(n);
            match self.unacked.compare_exchange_weak(current, next, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => break,
                Err(actual) => current = actual,
            }
        }
        self.notify.notify_one();
    }

    /// Waits while the stream is paused. There is a single waiter (the reader task), and
    /// `notify_one` stores a permit, so no wake-up is lost.
    async fn wait_for_credit(&self) {
        if self.unacked.load(Ordering::Acquire) <= self.config.max_unacked {
            return;
        }
        while self.unacked.load(Ordering::Acquire) > self.config.low_water {
            self.notify.notified().await;
        }
    }
}

enum WriteCmd {
    Data(Vec<u8>, oneshot::Sender<std::io::Result<()>>),
    End(oneshot::Sender<std::io::Result<()>>),
}

#[derive(Default)]
struct State {
    read_done: bool,
    write_done: bool,
    closed: bool,
}

struct StreamEntry {
    id: StreamId,
    writer: mpsc::UnboundedSender<WriteCmd>,
    flow: Arc<Flow>,
    /// Total output bytes handed to the sink.
    sent: AtomicU64,
    sink: Arc<dyn StreamSink>,
    state: Mutex<State>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
    registry: Weak<RegistryInner>,
    resize: Option<Box<dyn Fn(u16, u16) + Send + Sync>>,
    on_close: Mutex<Option<OnClose>>,
}

type OnClose = Box<dyn FnOnce(StreamId) + Send + Sync>;

impl StreamEntry {
    /// Tears the stream down once. `error` is reported before `closed`.
    fn finish(&self, error: Option<String>) {
        {
            let mut state = self.state.lock().unwrap();
            if state.closed {
                return;
            }
            state.closed = true;
        }
        if let Some(registry) = self.registry.upgrade() {
            registry.streams.lock().unwrap().remove(&self.id);
        }
        if let Some(message) = error {
            self.sink.event(StreamEvent::Error { message });
        }
        // Stop both tasks (a task aborting itself is fine: it takes effect at its next await
        // point), and report `closed` only once they are gone and the underlying handle is
        // dropped, so that reopening an exclusive device right after `closed` succeeds.
        let tasks: Vec<JoinHandle<()>> = self.tasks.lock().unwrap().drain(..).collect();
        for task in &tasks {
            task.abort();
        }
        let on_close = self.on_close.lock().unwrap().take();
        let sink = self.sink.clone();
        let (id, bytes) = (self.id, self.sent.load(Ordering::Acquire));
        tokio::spawn(async move {
            for task in tasks {
                let _ = task.await;
            }
            if let Some(on_close) = on_close {
                on_close(id);
            }
            sink.event(StreamEvent::Closed { bytes });
        });
    }

    fn mark(&self, read: bool) {
        let done = {
            let mut state = self.state.lock().unwrap();
            if read {
                state.read_done = true;
            } else {
                state.write_done = true;
            }
            state.read_done && state.write_done
        };
        if done {
            self.finish(None);
        }
    }
}

struct RegistryInner {
    next_id: AtomicU32,
    streams: Mutex<HashMap<StreamId, Arc<StreamEntry>>>,
    flow: FlowConfig,
}

/// Owns all open streams. Cheap to clone.
#[derive(Clone)]
pub struct StreamRegistry(Arc<RegistryInner>);

impl Default for StreamRegistry {
    fn default() -> Self {
        Self::new(FlowConfig::default())
    }
}

/// Optional per-stream behaviour.
#[derive(Default)]
pub struct StreamOptions {
    /// Called by `stream_resize`; streams without it ignore resizes.
    pub resize: Option<Box<dyn Fn(u16, u16) + Send + Sync>>,
    /// Called once the stream is closed and its reader and writer are dropped, before the
    /// `closed` event is sent.
    pub on_close: Option<OnClose>,
}

impl StreamRegistry {
    pub fn new(flow: FlowConfig) -> Self {
        Self(Arc::new(RegistryInner {
            next_id: AtomicU32::new(1),
            streams: Mutex::new(HashMap::new()),
            flow,
        }))
    }

    /// Registers a stream and starts pumping it. Must be called inside a tokio runtime.
    pub fn spawn<Rd, Wr>(&self, reader: Rd, writer: Wr, sink: Arc<dyn StreamSink>) -> StreamId
    where
        Rd: AsyncRead + Unpin + Send + 'static,
        Wr: AsyncWrite + Unpin + Send + 'static,
    {
        self.spawn_with(reader, writer, sink, StreamOptions::default())
    }

    pub fn spawn_with<Rd, Wr>(
        &self,
        reader: Rd,
        writer: Wr,
        sink: Arc<dyn StreamSink>,
        options: StreamOptions,
    ) -> StreamId
    where
        Rd: AsyncRead + Unpin + Send + 'static,
        Wr: AsyncWrite + Unpin + Send + 'static,
    {
        let id = self.0.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        let entry = Arc::new(StreamEntry {
            id,
            writer: tx,
            flow: Arc::new(Flow { unacked: AtomicUsize::new(0), notify: Notify::new(), config: self.0.flow }),
            sent: AtomicU64::new(0),
            sink,
            state: Mutex::new(State::default()),
            tasks: Mutex::new(Vec::new()),
            registry: Arc::downgrade(&self.0),
            resize: options.resize,
            on_close: Mutex::new(options.on_close),
        });
        self.0.streams.lock().unwrap().insert(id, entry.clone());

        // Held while spawning, so a task that finishes the stream right away waits in
        // `finish()` until both handles are registered (and get awaited there).
        let mut tasks = entry.tasks.lock().unwrap();
        tasks.push(tokio::spawn(read_loop(entry.clone(), reader)));
        tasks.push(tokio::spawn(write_loop(entry.clone(), writer, rx)));
        drop(tasks);
        id
    }

    fn get(&self, id: StreamId) -> Result<Arc<StreamEntry>, StreamError> {
        self.0.streams.lock().unwrap().get(&id).cloned().ok_or(StreamError::NotFound(id))
    }

    pub fn contains(&self, id: StreamId) -> bool {
        self.0.streams.lock().unwrap().contains_key(&id)
    }

    /// Writes all of `data`; resolves once it has been handed to the OS.
    pub async fn write(&self, id: StreamId, data: Vec<u8>) -> Result<(), StreamError> {
        let entry = self.get(id)?;
        let (tx, rx) = oneshot::channel();
        entry.writer.send(WriteCmd::Data(data, tx)).map_err(|_| StreamError::WriteClosed(id))?;
        rx.await.map_err(|_| StreamError::WriteClosed(id))?.map_err(StreamError::from)
    }

    /// Half-closes the write side after all pending writes.
    pub async fn end(&self, id: StreamId) -> Result<(), StreamError> {
        let entry = self.get(id)?;
        let (tx, rx) = oneshot::channel();
        entry.writer.send(WriteCmd::End(tx)).map_err(|_| StreamError::WriteClosed(id))?;
        rx.await.map_err(|_| StreamError::WriteClosed(id))?.map_err(StreamError::from)
    }

    pub fn ack(&self, id: StreamId, bytes: usize) -> Result<(), StreamError> {
        self.get(id)?.flow.ack(bytes);
        Ok(())
    }

    pub fn resize(&self, id: StreamId, cols: u16, rows: u16) -> Result<(), StreamError> {
        let entry = self.get(id)?;
        if let Some(resize) = &entry.resize {
            resize(cols, rows);
        }
        Ok(())
    }

    /// Closes the stream immediately, discarding pending writes. Emits `closed`.
    pub fn close(&self, id: StreamId) -> Result<(), StreamError> {
        self.get(id)?.finish(None);
        Ok(())
    }

    /// Number of unacknowledged output bytes (for tests and diagnostics).
    pub fn unacked(&self, id: StreamId) -> Result<usize, StreamError> {
        Ok(self.get(id)?.flow.unacked.load(Ordering::Acquire))
    }

    pub fn len(&self) -> usize {
        self.0.streams.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

async fn read_loop<Rd: AsyncRead + Unpin>(entry: Arc<StreamEntry>, mut reader: Rd) {
    let mut buf = vec![0u8; MAX_CHUNK];
    loop {
        entry.flow.wait_for_credit().await;
        let mut filled = match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => return entry.finish(Some(e.to_string())),
        };
        let mut eof = false;
        let mut error = None;
        // Coalesce whatever is already available, without waiting for more: a zero timeout
        // polls the read once. Interactive echo keeps its latency; floods become 64 KiB chunks.
        while filled < MAX_CHUNK {
            match tokio::time::timeout(std::time::Duration::ZERO, reader.read(&mut buf[filled..])).await {
                Err(_) => break,
                Ok(Ok(0)) => {
                    eof = true;
                    break;
                }
                Ok(Ok(n)) => filled += n,
                Ok(Err(e)) => {
                    error = Some(e.to_string());
                    break;
                }
            }
        }
        entry.flow.sent(filled);
        entry.sent.fetch_add(filled as u64, Ordering::AcqRel);
        if !entry.sink.data(buf[..filled].to_vec()) {
            // Nobody listens any more (webview reloaded): drop the stream.
            return entry.finish(None);
        }
        if let Some(message) = error {
            return entry.finish(Some(message));
        }
        if eof {
            break;
        }
    }
    entry.sink.event(StreamEvent::End { bytes: entry.sent.load(Ordering::Acquire) });
    entry.mark(true);
}

async fn write_loop<Wr: AsyncWrite + Unpin>(
    entry: Arc<StreamEntry>,
    mut writer: Wr,
    mut rx: mpsc::UnboundedReceiver<WriteCmd>,
) {
    while let Some(cmd) = rx.recv().await {
        match cmd {
            WriteCmd::Data(data, done) => {
                let result = async {
                    writer.write_all(&data).await?;
                    writer.flush().await
                }
                .await;
                let failed = result.as_ref().err().map(|e| e.to_string());
                let _ = done.send(result);
                if let Some(message) = failed {
                    return entry.finish(Some(message));
                }
            }
            WriteCmd::End(done) => {
                let result = writer.shutdown().await;
                let _ = done.send(result);
                rx.close();
                // Refuse writes queued behind the end.
                while let Ok(cmd) = rx.try_recv() {
                    let done = match cmd {
                        WriteCmd::Data(_, d) | WriteCmd::End(d) => d,
                    };
                    let _ = done.send(Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "write after end",
                    )));
                }
                // Keep the writer alive: dropping a split write half may close the socket.
                entry.mark(false);
                std::future::pending::<()>().await;
            }
        }
    }
}

#[cfg(test)]
mod tests;
