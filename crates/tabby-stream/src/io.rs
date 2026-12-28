//! Streams over any `AsyncRead` + `AsyncWrite` pair: TCP and Unix sockets (tabby-net), serial
//! ports (tabby-serial), the local SSH agent (tabby-ssh).
//!
//! [`StreamRegistry::spawn_io`] registers the pair and starts two tasks:
//!
//! * the reader waits for credit ([`crate::FlowControl`]) before every read, so a consumer that
//!   doesn't ack stops reading from the socket and TCP backpressure reaches the peer;
//! * the writer takes `stream_write` / `stream_end` requests in order. `stream_write` resolves
//!   once the bytes were written, `stream_end` once the write side was shut down.
//!
//! When the peer half-closes, an `{event:"end"}` is sent and the stream stays writable (Node
//! `allowHalfOpen` semantics; the frontend ends its side if it wants to). The stream finishes
//! once both directions are done, on `stream_close` / `stream_kill`, or on an I/O error (sent as
//! an `error` event). `closed` is sent only after both halves were dropped and the `on_close`
//! hook ran, so an exclusive device (a serial port) can be reopened as soon as `closed` arrives.

use crate::error::{Error, Result};
use crate::output::{StreamOptions, StreamOutput, MAX_CHUNK};
use crate::registry::{BoxFuture, StreamBackend, StreamRegistry};
use crate::sink::{StreamEvent, StreamSink};
use parking_lot::Mutex;
use std::any::Any;
use std::future::Future;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

/// Called by `stream_resize`.
pub type ResizeFn = Box<dyn Fn(u16, u16) -> Result<()> + Send + Sync>;
/// Called once with the stream id after both halves were dropped, before `closed` is sent.
pub type OnClose = Box<dyn FnOnce(u32) + Send>;

/// Options for [`StreamRegistry::spawn_io`].
pub struct IoOptions {
    /// [`StreamBackend::kind`], e.g. `"tcp"`, `"serial"`, `"agent"`.
    pub kind: &'static str,
    pub stream: StreamOptions,
    pub resize: Option<ResizeFn>,
    pub on_close: Option<OnClose>,
}

impl IoOptions {
    /// Default [`StreamOptions`] with no resize or close hook.
    pub fn new(kind: &'static str) -> Self {
        Self {
            kind,
            stream: StreamOptions::default(),
            resize: None,
            on_close: None,
        }
    }

    /// Replaces the default output options.
    pub fn stream_options(mut self, options: StreamOptions) -> Self {
        self.stream = options;
        self
    }

    /// Handles `stream_resize`, which is otherwise ignored.
    pub fn on_resize(mut self, f: impl Fn(u16, u16) -> Result<()> + Send + Sync + 'static) -> Self {
        self.resize = Some(Box::new(f));
        self
    }

    /// Runs once both halves are dropped, before `closed` is sent.
    pub fn on_close(mut self, f: impl FnOnce(u32) + Send + 'static) -> Self {
        self.on_close = Some(Box::new(f));
        self
    }
}

enum WriteCmd {
    Data(Vec<u8>, Option<oneshot::Sender<Result<()>>>),
    End(oneshot::Sender<Result<()>>),
}

#[derive(Default)]
struct Halves {
    read_done: bool,
    write_done: bool,
    error: Option<String>,
}

/// The [`StreamBackend`] of an I/O stream.
pub struct IoStream {
    kind: &'static str,
    id: u32,
    writer: mpsc::UnboundedSender<WriteCmd>,
    cancel: CancellationToken,
    resize: Option<ResizeFn>,
}

impl IoStream {
    fn send(&self, cmd: WriteCmd) -> Result<()> {
        self.writer
            .send(cmd)
            .map_err(|_| Error::closed(format!("stream {} is closed for writing", self.id)))
    }

    /// True once the stream is shutting down.
    pub fn is_closing(&self) -> bool {
        self.cancel.is_cancelled()
    }
}

impl StreamBackend for IoStream {
    fn kind(&self) -> &'static str {
        self.kind
    }

    fn write(&self, data: &[u8]) -> Result<()> {
        self.send(WriteCmd::Data(data.to_vec(), None))
    }

    fn write_async(self: Arc<Self>, data: Vec<u8>) -> BoxFuture<Result<()>> {
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            self.send(WriteCmd::Data(data, Some(tx)))?;
            rx.await
                .map_err(|_| Error::closed(format!("stream {} was closed", self.id)))?
        })
    }

    fn end(self: Arc<Self>) -> BoxFuture<Result<()>> {
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            self.send(WriteCmd::End(tx))?;
            rx.await
                .map_err(|_| Error::closed(format!("stream {} was closed", self.id)))?
        })
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        match &self.resize {
            Some(f) => f(cols, rows),
            None => Ok(()),
        }
    }

    fn close(&self) -> Result<()> {
        self.cancel.cancel();
        Ok(())
    }

    fn as_any(self: Arc<Self>) -> Arc<dyn Any + Send + Sync> {
        self
    }
}

/// Spawn on the current Tokio runtime if there is one (so sockets created by a test's runtime
/// stay on it), else on Tauri's.
fn spawn<F>(future: F) -> tokio::task::JoinHandle<()>
where
    F: Future<Output = ()> + Send + 'static,
{
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => handle.spawn(future),
        Err(_) => match tauri::async_runtime::spawn(future) {
            tauri::async_runtime::JoinHandle::Tokio(h) => h,
        },
    }
}

impl StreamRegistry {
    /// Register a reader/writer pair as a stream and start pumping it. See the [module
    /// docs](self) for the semantics.
    pub fn spawn_io<Rd, Wr>(
        &self,
        reader: Rd,
        writer: Wr,
        sink: Arc<dyn StreamSink>,
        options: IoOptions,
    ) -> Result<(u32, Arc<IoStream>)>
    where
        Rd: AsyncRead + Unpin + Send + 'static,
        Wr: AsyncWrite + Unpin + Send + 'static,
    {
        let IoOptions {
            kind,
            stream,
            resize,
            on_close,
        } = options;
        self.open(sink, stream, move |output| {
            let id = output.id();
            let cancel = CancellationToken::new();
            let halves = Arc::new(Mutex::new(Halves::default()));
            let (tx, rx) = mpsc::unbounded_channel();
            let reader_task = spawn(read_loop(
                reader,
                output.clone(),
                cancel.clone(),
                halves.clone(),
            ));
            let writer_task = spawn(write_loop(writer, rx, cancel.clone(), halves.clone()));
            spawn(async move {
                let _ = reader_task.await;
                let _ = writer_task.await;
                if let Some(on_close) = on_close {
                    on_close(id);
                }
                let error = halves.lock().error.take();
                output.finish(error.map(StreamEvent::error));
            });
            Ok(Arc::new(IoStream {
                kind,
                id,
                writer: tx,
                cancel,
                resize,
            }))
        })
    }
}

/// Mark one direction as done; once both are, the stream finishes.
fn mark_done(halves: &Mutex<Halves>, cancel: &CancellationToken, read: bool) {
    let mut h = halves.lock();
    if read {
        h.read_done = true;
    } else {
        h.write_done = true;
    }
    if h.read_done && h.write_done {
        cancel.cancel();
    }
}

fn fail(halves: &Mutex<Halves>, cancel: &CancellationToken, message: String) {
    halves.lock().error.get_or_insert(message);
    cancel.cancel();
}

async fn read_loop<Rd: AsyncRead + Unpin>(
    mut reader: Rd,
    output: StreamOutput,
    cancel: CancellationToken,
    halves: Arc<Mutex<Halves>>,
) {
    let mut buf = vec![0u8; MAX_CHUNK];
    loop {
        let writable = tokio::select! {
            _ = cancel.cancelled() => return,
            ok = output.wait_writable() => ok,
        };
        if !writable {
            return;
        }
        let read = tokio::select! {
            _ = cancel.cancelled() => return,
            r = reader.read(&mut buf) => r,
        };
        match read {
            Ok(0) => {
                output.event(StreamEvent::end());
                mark_done(&halves, &cancel, true);
                return;
            }
            Ok(n) => {
                output.try_push(buf[..n].to_vec());
            }
            Err(e) => return fail(&halves, &cancel, e.to_string()),
        }
    }
}

async fn write_loop<Wr: AsyncWrite + Unpin>(
    mut writer: Wr,
    mut rx: mpsc::UnboundedReceiver<WriteCmd>,
    cancel: CancellationToken,
    halves: Arc<Mutex<Halves>>,
) {
    loop {
        let cmd = tokio::select! {
            _ = cancel.cancelled() => return,
            c = rx.recv() => c,
        };
        match cmd {
            None => return cancel.cancel(),
            Some(WriteCmd::Data(data, done)) => {
                let result = tokio::select! {
                    _ = cancel.cancelled() => return,
                    r = async {
                        writer.write_all(&data).await?;
                        writer.flush().await
                    } => r,
                };
                let failed = result.as_ref().err().map(|e| e.to_string());
                if let Some(done) = done {
                    let _ = done.send(result.map_err(Error::from));
                }
                if let Some(message) = failed {
                    return fail(&halves, &cancel, message);
                }
            }
            Some(WriteCmd::End(done)) => {
                let result = writer.shutdown().await;
                let _ = done.send(result.map_err(Error::from));
                // Refuse writes queued behind the end.
                rx.close();
                while let Ok(cmd) = rx.try_recv() {
                    let done = match cmd {
                        WriteCmd::Data(_, d) => d,
                        WriteCmd::End(d) => Some(d),
                    };
                    if let Some(done) = done {
                        let _ = done.send(Err(Error::closed("write after end")));
                    }
                }
                mark_done(&halves, &cancel, false);
                // Keep the write half alive until the stream finishes: dropping a split
                // socket's write half may close the whole socket.
                cancel.cancelled().await;
                return;
            }
        }
    }
}
