//! The stream registry: maps `id: u32` to a live [`StreamBackend`] and its [`StreamOutput`].

use crate::error::{Error, Result};
use crate::output::{StreamOptions, StreamOutput};
use crate::sink::StreamSink;
use parking_lot::RwLock;
use std::any::Any;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Weak};

/// A boxed, `Send` future returned by the async [`StreamBackend`] methods.
pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

/// The consumer-facing side of a byte stream: something that can be written to, resized,
/// closed and killed. Output and events go the other way through the [`StreamOutput`] the
/// backend received when it was registered.
///
/// Implementations must not block for long in these methods (they run on the IPC thread):
/// queue the work to the stream's own thread or task instead.
pub trait StreamBackend: Send + Sync + 'static {
    /// Short name of the stream kind, e.g. `"pty"`, `"ssh"`, `"tcp"`, `"serial"`.
    fn kind(&self) -> &'static str;

    /// Write bytes to the stream (keystrokes, pasted text, file data) without waiting.
    fn write(&self, data: &[u8]) -> Result<()>;

    /// Write bytes and resolve once they were handed to the underlying resource (socket, SSH
    /// channel). This is what `stream_write` awaits, so the frontend's write promise can be
    /// used for flow control on the input side. Defaults to [`write`](Self::write).
    fn write_async(self: Arc<Self>, data: Vec<u8>) -> BoxFuture<Result<()>> {
        Box::pin(async move { self.write(&data) })
    }

    /// Half-close: no more input will be written (TCP `shutdown(SHUT_WR)`, SSH EOF). Output
    /// keeps flowing until the remote side closes. Unsupported by default.
    fn end(self: Arc<Self>) -> BoxFuture<Result<()>> {
        let kind = self.kind();
        Box::pin(async move {
            Err(Error::unsupported(format!("{kind} streams can't be half-closed")))
        })
    }

    /// Change the terminal size. No-op by default (only meaningful for ptys and shell
    /// channels).
    fn resize(&self, _cols: u16, _rows: u16) -> Result<()> {
        Ok(())
    }

    /// Close the stream gracefully. The backend should then call
    /// [`StreamOutput::finish`] once it has actually ended.
    fn close(&self) -> Result<()>;

    /// Kill the stream (processes: send `signal`, default SIGTERM/terminate). Defaults to
    /// [`close`](Self::close).
    fn kill(&self, _signal: Option<&str>) -> Result<()> {
        self.close()
    }

    /// For downcasting to the concrete type with [`StreamRegistry::get_as`].
    fn as_any(self: Arc<Self>) -> Arc<dyn Any + Send + Sync>;
}

struct Entry {
    backend: Arc<dyn StreamBackend>,
    output: StreamOutput,
}

struct Inner {
    next_id: AtomicU32,
    streams: RwLock<HashMap<u32, Entry>>,
}

/// All live streams. Cheap to clone (shared state); the app manages one instance as Tauri
/// state so every crate's commands see the same ids.
#[derive(Clone)]
pub struct StreamRegistry {
    inner: Arc<Inner>,
}

impl Default for StreamRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl StreamRegistry {
    /// An empty registry; ids start at 1.
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                next_id: AtomicU32::new(1),
                streams: RwLock::new(HashMap::new()),
            }),
        }
    }

    /// Register a new stream.
    ///
    /// `make` receives the stream's [`StreamOutput`] and returns the backend; it typically
    /// spawns a reader thread/task that owns a clone of the output. If `make` fails nothing is
    /// registered and no events are sent. Returns the new id.
    pub fn open<B, F>(
        &self,
        sink: Arc<dyn StreamSink>,
        options: StreamOptions,
        make: F,
    ) -> Result<(u32, Arc<B>)>
    where
        B: StreamBackend,
        F: FnOnce(StreamOutput) -> Result<Arc<B>>,
    {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let output = StreamOutput::new(id, sink, options);
        let weak: Weak<Inner> = Arc::downgrade(&self.inner);
        output.set_on_finished(Box::new(move |id| {
            if let Some(inner) = weak.upgrade() {
                inner.streams.write().remove(&id);
            }
        }));
        let backend = match make(output.clone()) {
            Ok(b) => b,
            Err(e) => {
                // Stop the pump without telling the consumer anything.
                output.detach_silently();
                output.finish(None);
                return Err(e);
            }
        };
        self.inner.streams.write().insert(
            id,
            Entry {
                backend: backend.clone() as Arc<dyn StreamBackend>,
                output: output.clone(),
            },
        );
        if output.is_finished() {
            // The stream ended while `make` ran, possibly before it was inserted.
            self.inner.streams.write().remove(&id);
        }
        Ok((id, backend))
    }

    /// Whether stream `id` is still registered.
    pub fn contains(&self, id: u32) -> bool {
        self.inner.streams.read().contains_key(&id)
    }

    /// Ids of the live streams, sorted.
    pub fn ids(&self) -> Vec<u32> {
        let mut ids: Vec<u32> = self.inner.streams.read().keys().copied().collect();
        ids.sort_unstable();
        ids
    }

    /// Number of live streams.
    pub fn len(&self) -> usize {
        self.inner.streams.read().len()
    }

    /// Whether no stream is live.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The backend of stream `id`.
    pub fn get(&self, id: u32) -> Result<Arc<dyn StreamBackend>> {
        self.inner
            .streams
            .read()
            .get(&id)
            .map(|e| e.backend.clone())
            .ok_or_else(|| Error::not_found(format!("no stream with id {id}")))
    }

    /// The backend of stream `id` as its concrete type, e.g. `get_as::<PtyStream>(id)`.
    pub fn get_as<B: StreamBackend>(&self, id: u32) -> Result<Arc<B>> {
        let backend = self.get(id)?;
        let kind = backend.kind();
        backend
            .as_any()
            .downcast::<B>()
            .map_err(|_| Error::invalid_argument(format!("stream {id} is a {kind} stream")))
    }

    /// The output handle of stream `id`.
    pub fn output(&self, id: u32) -> Result<StreamOutput> {
        self.inner
            .streams
            .read()
            .get(&id)
            .map(|e| e.output.clone())
            .ok_or_else(|| Error::not_found(format!("no stream with id {id}")))
    }

    /// Write without waiting (see [`StreamBackend::write`]).
    pub fn write(&self, id: u32, data: &[u8]) -> Result<()> {
        self.get(id)?.write(data)
    }

    /// Write and wait until the backend took the data (see [`StreamBackend::write_async`]).
    pub async fn write_async(&self, id: u32, data: Vec<u8>) -> Result<()> {
        self.get(id)?.write_async(data).await
    }

    /// Half-close the write side (see [`StreamBackend::end`]).
    pub async fn end(&self, id: u32) -> Result<()> {
        self.get(id)?.end().await
    }

    /// Resizes stream `id`'s terminal; `notFound` if it is gone.
    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<()> {
        self.get(id)?.resize(cols, rows)
    }

    /// Acknowledge `bytes` of output of stream `id`. Unknown ids are ignored (the stream may
    /// have ended while the frontend was still consuming its output).
    pub fn ack(&self, id: u32, bytes: usize) {
        if let Ok(output) = self.output(id) {
            output.flow().ack(bytes);
        }
    }

    /// Closes stream `id` gracefully; `notFound` if it is gone.
    pub fn close(&self, id: u32) -> Result<()> {
        self.get(id)?.close()
    }

    /// Kills stream `id` (see [`StreamBackend::kill`]); `notFound` if it is gone.
    pub fn kill(&self, id: u32, signal: Option<&str>) -> Result<()> {
        self.get(id)?.kill(signal)
    }

    /// Point stream `id` at a new consumer (window reload / tab recovery).
    pub fn attach(&self, id: u32, sink: Arc<dyn StreamSink>) -> Result<()> {
        self.output(id)?.attach(sink);
        Ok(())
    }

    /// Hold stream `id`'s output until the next [`attach`](Self::attach) (see
    /// [`StreamOutput::hold`]). Returns the bytes its current consumer was sent.
    pub fn hold(&self, id: u32) -> Result<u64> {
        Ok(self.output(id)?.hold())
    }

    /// Close every stream (app shutdown).
    pub fn close_all(&self) {
        let backends: Vec<_> = self
            .inner
            .streams
            .read()
            .values()
            .map(|e| e.backend.clone())
            .collect();
        for b in backends {
            let _ = b.close();
        }
    }
}
