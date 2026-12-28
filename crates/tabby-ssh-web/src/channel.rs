//! An activated channel: the browser counterpart of `crates/tabby-ssh/src/channel.rs`. Output
//! goes to the page's `onData` callback and events to `onEvent`, in the `tabby-stream` event
//! format (`{event, data?, position}`) that the russh shim's `StreamClient` reads; input comes
//! from the `stream_*` commands.
//!
//! As on the desktop there is no backpressure: russh hands every channel's data to one session
//! loop, so the pump drains the channel at once and `stream_ack` is ignored.

use std::cell::Cell;
use std::ops::Deref;
use std::rc::Rc;
use std::sync::Arc;

use bytes::Bytes;
use russh::client::Msg;
use russh::{Channel, ChannelWriteHalf};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::channel_core::{self, ChannelOutput, ChannelRequests, Exit, Replies};
use crate::error::{Error, Result};
use crate::rt;

/// Where a channel's output goes: bytes to the data callback, JSON events to the event callback.
pub trait Output {
    /// Bytes for the channel's `onData` callback.
    fn data(&self, bytes: Vec<u8>);
    /// A stream event for the channel's `onEvent` callback.
    fn event(&self, event: Value);
}

/// Counts the bytes sent so far, so every event carries its `position`.
struct Sink {
    output: Rc<dyn Output>,
    position: Cell<u64>,
    finished: Cell<bool>,
}

impl Sink {
    fn data(&self, bytes: Vec<u8>) {
        if self.finished.get() || bytes.is_empty() {
            return;
        }
        self.position.set(self.position.get() + bytes.len() as u64);
        self.output.data(bytes);
    }

    fn event(&self, event: &str, data: Option<Value>) {
        if self.finished.get() {
            return;
        }
        let mut e = json!({ "event": event, "position": self.position.get() });
        if let Some(data) = data {
            e["data"] = data;
        }
        self.output.event(e);
    }

    /// `error` (if any), then `closed`, once.
    fn finish(&self, error: Option<String>) {
        if let Some(message) = error {
            self.event("error", Some(json!({ "message": message })));
        }
        self.event("closed", None);
        self.finished.set(true);
    }
}

enum Op {
    Data(Bytes, oneshot::Sender<Result<()>>),
    Eof(oneshot::Sender<Result<()>>),
    Resize(u32, u32),
    Close,
}

impl ChannelOutput for Rc<Sink> {
    fn data(&self, data: Vec<u8>) {
        Sink::data(self, data);
    }

    fn emit(&self, event: &'static str, data: Option<Value>) {
        self.event(event, data);
    }

    fn exit(&self, exit: Exit) {
        self.event(
            "exit",
            Some(match exit {
                Exit::Status(code) => json!({ "code": code }),
                Exit::Signal {
                    signal,
                    core_dumped,
                    error_message,
                } => json!({
                    "signal": signal,
                    "coreDumped": core_dumped,
                    "errorMessage": error_message,
                }),
            }),
        );
    }

    fn closed(&self) {
        self.finish(None);
    }
}

/// A channel in use by the page; derefs to [`ChannelRequests`].
pub struct WebChannel {
    requests: ChannelRequests,
    ops: mpsc::UnboundedSender<Op>,
    sink: Rc<Sink>,
    cancel: Rc<tokio::sync::Notify>,
}

/// The channel requests (`request_pty`, `signal`, ...).
impl Deref for WebChannel {
    type Target = ChannelRequests;

    fn deref(&self) -> &ChannelRequests {
        &self.requests
    }
}

async fn run_ops(write: Arc<ChannelWriteHalf<Msg>>, mut ops: mpsc::UnboundedReceiver<Op>) {
    while let Some(op) = ops.recv().await {
        match op {
            Op::Data(data, done) => {
                let _ = done.send(write.data_bytes(data).await.map_err(Error::ssh));
            }
            Op::Eof(done) => {
                let _ = done.send(write.eof().await.map_err(Error::ssh));
            }
            Op::Resize(cols, rows) => {
                if let Err(e) = write.window_change(cols, rows, 0, 0).await {
                    log::debug!("ssh window change failed: {e}");
                }
            }
            Op::Close => {
                let _ = write.close().await;
                return;
            }
        }
    }
}

impl WebChannel {
    /// Starts draining the channel into `output` on the page's event loop.
    pub fn spawn(channel: Channel<Msg>, output: Rc<dyn Output>) -> Rc<Self> {
        let (read, write) = channel.split();
        let write = Arc::new(write);
        let sink = Rc::new(Sink {
            output,
            position: Cell::new(0),
            finished: Cell::new(false),
        });
        let replies: Replies = Default::default();
        let cancel = Rc::new(tokio::sync::Notify::new());
        let (ops, ops_rx) = mpsc::unbounded_channel();
        rt::spawn(run_ops(write.clone(), ops_rx));
        let cancelled = {
            let cancel = cancel.clone();
            async move { cancel.notified().await }
        };
        rt::spawn(channel_core::pump(read, sink.clone(), replies.clone(), cancelled));
        Rc::new(Self {
            requests: ChannelRequests::new(write, replies),
            ops,
            sink,
            cancel,
        })
    }

    /// Whether `closed` was already reported.
    pub fn is_finished(&self) -> bool {
        self.sink.finished.get()
    }

    fn op(&self, op: Op) -> Result<()> {
        if self.is_finished() {
            return Err(Error::closed("The stream is closed"));
        }
        self.ops
            .send(op)
            .map_err(|_| Error::closed("The stream is closed"))
    }

    async fn op_and_wait(
        &self,
        make: impl FnOnce(oneshot::Sender<Result<()>>) -> Op,
    ) -> Result<()> {
        let (tx, rx) = oneshot::channel();
        self.op(make(tx))?;
        rx.await
            .map_err(|_| Error::closed("The stream is closed"))?
    }

    /// Resolves once the data was sent within the channel's window.
    pub async fn write(&self, data: Vec<u8>) -> Result<()> {
        self.op_and_wait(|tx| Op::Data(Bytes::from(data), tx)).await
    }

    /// Half-closes: no more input, output keeps arriving.
    pub async fn eof(&self) -> Result<()> {
        self.op_and_wait(Op::Eof).await
    }

    /// Queues a new terminal size, in cells.
    pub fn resize(&self, cols: u32, rows: u32) -> Result<()> {
        self.op(Op::Resize(cols, rows))
    }

    /// Final on our side right away, as on the desktop: OpenSSH may never confirm the close.
    pub fn close(&self) {
        if self.is_finished() {
            return;
        }
        let _ = self.ops.send(Op::Close);
        self.cancel.notify_one();
        self.sink.finish(None);
    }
}
