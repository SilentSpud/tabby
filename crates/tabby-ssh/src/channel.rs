//! An activated SSH channel as a `tabby-stream` stream (CONTRACTS 2.1): output and events go
//! to the frontend, channel requests wait for the server's reply.
//!
//! **No per-channel backpressure.** russh adjusts the SSH window as soon as data arrives and
//! hands every channel's data to it through one session loop; if a channel's consumer stopped
//! reading, that loop would block and stall every channel of the connection. So the pump here
//! drains the russh channel immediately and the stream is registered with flow control off
//! ([`stream_options`]): `stream_ack` is accepted and ignored, and the frontend doesn't need to
//! ack SSH channels at all. This matches the npm `russh` binding, which buffered without limit.

use std::any::Any;
use std::ops::Deref;
use std::sync::Arc;

use bytes::Bytes;
use russh::client::Msg;
use russh::{Channel, ChannelWriteHalf};
use serde_json::{Value, json};
use tabby_stream::{
    BoxFuture, FlowConfig, StreamBackend, StreamEvent, StreamOptions, StreamOutput,
    TERMINAL_MAX_CHUNK,
};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::channel_core::{self, ChannelOutput, ChannelRequests, Exit, Replies};
use crate::error::Error;

/// Stream options for SSH channels and agent connections: credit flow control off (see the
/// module docs). A channel that gets a PTY switches to terminal-sized messages
/// ([`SshChannel::request_pty`]); SFTP, forwards and the agent keep these.
pub fn stream_options() -> StreamOptions {
    StreamOptions {
        flow: FlowConfig {
            enabled: false,
            ..FlowConfig::default()
        },
        ..StreamOptions::default()
    }
}

/// An activated channel registered as a stream; derefs to [`ChannelRequests`] for channel requests.
pub struct SshChannel {
    /// Stream operations go through `ops`, channel requests through `requests`.
    requests: ChannelRequests,
    ops: mpsc::UnboundedSender<Op>,
    output: StreamOutput,
    cancel: CancellationToken,
}

/// The channel requests (`request_pty`, `signal`, ...).
impl Deref for SshChannel {
    type Target = ChannelRequests;

    fn deref(&self) -> &ChannelRequests {
        &self.requests
    }
}

/// `{event:"exit", data:{code, signal, coreDumped, errorMessage}}`.
fn exit_event(
    code: Option<u32>,
    signal: Option<String>,
    core_dumped: Option<bool>,
    error_message: Option<String>,
) -> StreamEvent {
    StreamEvent::new(
        "exit",
        Some(json!({
            "code": code,
            "signal": signal,
            "coreDumped": core_dumped,
            "errorMessage": error_message,
        })),
    )
}

/// Stream operations, applied in order by one task per channel so that e.g. a resize lands
/// between the writes it was issued between.
enum Op {
    Data(Bytes, Option<oneshot::Sender<tabby_stream::Result<()>>>),
    Eof(oneshot::Sender<tabby_stream::Result<()>>),
    Resize(u32, u32),
    Close,
}

async fn run_ops(write: Arc<ChannelWriteHalf<Msg>>, mut ops: mpsc::UnboundedReceiver<Op>) {
    while let Some(op) = ops.recv().await {
        match op {
            Op::Data(data, done) => {
                let r = write.data_bytes(data).await.map_err(|e| Error::ssh(e).into());
                match done {
                    Some(done) => {
                        let _ = done.send(r);
                    }
                    None => {
                        if let Err(e) = r {
                            log::debug!("ssh channel write failed: {e}");
                        }
                    }
                }
            }
            Op::Eof(done) => {
                let _ = done.send(write.eof().await.map_err(|e| Error::ssh(e).into()));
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

impl SshChannel {
    /// Starts pumping the channel's output into `output`.
    pub fn spawn(channel: Channel<Msg>, output: StreamOutput) -> Arc<Self> {
        let (read, write) = channel.split();
        let write = Arc::new(write);
        let replies: Replies = Default::default();
        let cancel = CancellationToken::new();
        let (ops, ops_rx) = mpsc::unbounded_channel();
        let this = Arc::new(Self {
            requests: ChannelRequests::new(write.clone(), replies.clone()),
            ops,
            output: output.clone(),
            cancel: cancel.clone(),
        });
        tokio::spawn(run_ops(write, ops_rx));
        tokio::spawn(channel_core::pump(read, output, replies, cancel.cancelled_owned()));
        this
    }

    fn op(&self, op: Op) -> tabby_stream::Result<()> {
        self.check_open()?;
        self.ops
            .send(op)
            .map_err(|_| tabby_stream::Error::closed("channel is closed"))
    }

    /// Where the channel's data and events go.
    pub fn output(&self) -> &StreamOutput {
        &self.output
    }

    /// Shadows [`ChannelRequests::request_pty`]: a shell's bulk output (`cat` of a big file)
    /// then goes in terminal-sized messages, like a local PTY's.
    pub async fn request_pty(
        &self,
        term: &str,
        cols: u32,
        rows: u32,
        pix_width: u32,
        pix_height: u32,
    ) -> crate::error::Result<()> {
        self.requests
            .request_pty(term, cols, rows, pix_width, pix_height)
            .await?;
        self.output.set_max_chunk(TERMINAL_MAX_CHUNK);
        Ok(())
    }

    fn check_open(&self) -> tabby_stream::Result<()> {
        if self.output.is_finished() {
            return Err(tabby_stream::Error::closed("channel is closed"));
        }
        Ok(())
    }
}

impl StreamBackend for SshChannel {
    fn kind(&self) -> &'static str {
        "ssh"
    }

    /// Queued without waiting; `stream_write` uses [`write_async`](Self::write_async).
    fn write(&self, data: &[u8]) -> tabby_stream::Result<()> {
        self.op(Op::Data(Bytes::copy_from_slice(data), None))
    }

    /// Resolves once the data was sent within the channel's send window.
    fn write_async(self: Arc<Self>, data: Vec<u8>) -> BoxFuture<tabby_stream::Result<()>> {
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            self.op(Op::Data(Bytes::from(data), Some(tx)))?;
            rx.await
                .map_err(|_| tabby_stream::Error::closed("channel is closed"))?
        })
    }

    /// Sends EOF after the queued writes.
    fn end(self: Arc<Self>) -> BoxFuture<tabby_stream::Result<()>> {
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            self.op(Op::Eof(tx))?;
            rx.await
                .map_err(|_| tabby_stream::Error::closed("channel is closed"))?
        })
    }

    /// `window-change`, ordered with the writes around it.
    fn resize(&self, cols: u16, rows: u16) -> tabby_stream::Result<()> {
        self.op(Op::Resize(cols.into(), rows.into()))
    }

    /// Final on our side right away: OpenSSH only confirms the close once the session's
    /// process is gone, which may be never. Anything the server still sends for this channel
    /// is dropped by russh.
    fn close(&self) -> tabby_stream::Result<()> {
        if self.output.is_finished() {
            return Ok(());
        }
        let _ = self.ops.send(Op::Close);
        self.cancel.cancel();
        self.output.finish(None);
        Ok(())
    }

    fn as_any(self: Arc<Self>) -> Arc<dyn Any + Send + Sync> {
        self
    }
}

impl ChannelOutput for StreamOutput {
    /// Never waits for credit (see the module docs).
    fn data(&self, data: Vec<u8>) {
        self.try_push(data);
    }

    fn emit(&self, event: &'static str, data: Option<Value>) {
        self.event(StreamEvent::new(event, data));
    }

    fn exit(&self, exit: Exit) {
        self.event(match exit {
            Exit::Status(code) => exit_event(Some(code), None, None, None),
            Exit::Signal {
                signal,
                core_dumped,
                error_message,
            } => exit_event(None, Some(signal), Some(core_dumped), Some(error_message)),
        });
    }

    fn closed(&self) {
        self.finish(None);
    }
}
