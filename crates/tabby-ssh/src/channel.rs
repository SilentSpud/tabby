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
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use base64::Engine;
use bytes::Bytes;
use russh::client::Msg;
use russh::{Channel, ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Sig};
use serde_json::json;
use tabby_stream::{BoxFuture, FlowConfig, StreamBackend, StreamEvent, StreamOptions, StreamOutput};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::error::{Error, Result};

/// Terminal modes are not sent (the npm binding did not send any either).
const NO_MODES: &[(russh::Pty, u32)] = &[];

/// Stream options for SSH channels and agent connections: credit flow control off (see the
/// module docs).
pub fn stream_options() -> StreamOptions {
    StreamOptions {
        flow: FlowConfig {
            enabled: false,
            ..FlowConfig::default()
        },
        ..StreamOptions::default()
    }
}

pub struct SshChannel {
    /// For channel requests; stream operations go through `ops`.
    write: Arc<ChannelWriteHalf<Msg>>,
    ops: mpsc::UnboundedSender<Op>,
    /// Pending `want_reply` requests, answered in order (RFC 4254 5.4).
    replies: Arc<Mutex<VecDeque<oneshot::Sender<bool>>>>,
    request_lock: tokio::sync::Mutex<()>,
    output: StreamOutput,
    cancel: CancellationToken,
}

pub fn signal_name(sig: &Sig) -> String {
    match sig {
        Sig::ABRT => "ABRT".into(),
        Sig::ALRM => "ALRM".into(),
        Sig::FPE => "FPE".into(),
        Sig::HUP => "HUP".into(),
        Sig::ILL => "ILL".into(),
        Sig::INT => "INT".into(),
        Sig::KILL => "KILL".into(),
        Sig::PIPE => "PIPE".into(),
        Sig::QUIT => "QUIT".into(),
        Sig::SEGV => "SEGV".into(),
        Sig::TERM => "TERM".into(),
        Sig::USR1 => "USR1".into(),
        Sig::Custom(c) => c.clone(),
    }
}

pub fn signal_from_name(name: &str) -> Sig {
    let name = name.trim_start_matches("SIG");
    match name {
        "ABRT" => Sig::ABRT,
        "ALRM" => Sig::ALRM,
        "FPE" => Sig::FPE,
        "HUP" => Sig::HUP,
        "ILL" => Sig::ILL,
        "INT" => Sig::INT,
        "KILL" => Sig::KILL,
        "PIPE" => Sig::PIPE,
        "QUIT" => Sig::QUIT,
        "SEGV" => Sig::SEGV,
        "TERM" => Sig::TERM,
        "USR1" => Sig::USR1,
        other => Sig::Custom(other.to_string()),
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
        let replies: Arc<Mutex<VecDeque<oneshot::Sender<bool>>>> = Default::default();
        let cancel = CancellationToken::new();
        let (ops, ops_rx) = mpsc::unbounded_channel();
        let this = Arc::new(Self {
            write: write.clone(),
            ops,
            replies: replies.clone(),
            request_lock: tokio::sync::Mutex::new(()),
            output: output.clone(),
            cancel: cancel.clone(),
        });
        tokio::spawn(run_ops(write, ops_rx));
        tokio::spawn(pump(read, output, replies, cancel));
        this
    }

    fn op(&self, op: Op) -> tabby_stream::Result<()> {
        self.check_open()?;
        self.ops
            .send(op)
            .map_err(|_| tabby_stream::Error::closed("channel is closed"))
    }

    /// Sends a `want_reply` request and waits for the server's answer.
    async fn request<F>(&self, what: &str, send: F) -> Result<()>
    where
        F: Future<Output = std::result::Result<(), russh::Error>>,
    {
        let rx = {
            let _guard = self.request_lock.lock().await;
            let (tx, rx) = oneshot::channel();
            self.replies.lock().unwrap().push_back(tx);
            if let Err(e) = send.await {
                self.replies.lock().unwrap().pop_back();
                return Err(Error::ssh(e));
            }
            rx
        };
        match rx.await {
            Ok(true) => Ok(()),
            Ok(false) => Err(Error::new("requestFailed", format!("Unable to request {what}"))),
            Err(_) => Err(Error::new(
                "closed",
                format!("Unable to request {what}: the channel was closed"),
            )),
        }
    }

    pub async fn request_pty(
        &self,
        term: &str,
        cols: u32,
        rows: u32,
        pix_width: u32,
        pix_height: u32,
    ) -> Result<()> {
        self.request(
            "PTY",
            self.write
                .request_pty(true, term, cols, rows, pix_width, pix_height, NO_MODES),
        )
        .await
    }

    pub async fn request_shell(&self) -> Result<()> {
        self.request("shell", self.write.request_shell(true)).await
    }

    pub async fn request_exec(&self, command: &str) -> Result<()> {
        self.request("exec", self.write.exec(true, command.as_bytes().to_vec()))
            .await
    }

    pub async fn request_subsystem(&self, name: &str) -> Result<()> {
        self.request("subsystem", self.write.request_subsystem(true, name))
            .await
    }

    /// Servers commonly refuse variables outside `AcceptEnv`; that is not an error.
    pub async fn request_env(&self, name: &str, value: &str) -> Result<bool> {
        match self
            .request("env", self.write.set_env(true, name, value))
            .await
        {
            Ok(()) => Ok(true),
            Err(e) if e.kind == "requestFailed" => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub async fn request_x11(
        &self,
        single_connection: bool,
        auth_protocol: &str,
        auth_cookie: &str,
        screen_number: u32,
    ) -> Result<()> {
        self.request(
            "X11 forwarding",
            self.write.request_x11(
                true,
                single_connection,
                auth_protocol,
                auth_cookie,
                screen_number,
            ),
        )
        .await
    }

    pub async fn request_agent_forwarding(&self) -> Result<()> {
        self.request("agent forwarding", self.write.agent_forward(true))
            .await
    }

    pub async fn window_change(
        &self,
        cols: u32,
        rows: u32,
        pix_width: u32,
        pix_height: u32,
    ) -> Result<()> {
        self.write
            .window_change(cols, rows, pix_width, pix_height)
            .await
            .map_err(Error::ssh)
    }

    pub async fn signal(&self, name: &str) -> Result<()> {
        self.write
            .signal(signal_from_name(name))
            .await
            .map_err(Error::ssh)
    }

    pub fn output(&self) -> &StreamOutput {
        &self.output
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

async fn pump(
    mut read: ChannelReadHalf,
    output: StreamOutput,
    replies: Arc<Mutex<VecDeque<oneshot::Sender<bool>>>>,
    cancel: CancellationToken,
) {
    loop {
        let msg = tokio::select! {
            m = read.wait() => m,
            _ = cancel.cancelled() => break,
        };
        match msg {
            None | Some(ChannelMsg::Close) => break,
            // Never wait for credit here (see the module docs).
            Some(ChannelMsg::Data { data }) => {
                output.try_push(data.to_vec());
            }
            Some(ChannelMsg::Eof) => {
                output.event(StreamEvent::end());
            }
            Some(ChannelMsg::ExtendedData { data, ext }) => {
                output.event(StreamEvent::new(
                    "extendedData",
                    Some(json!({
                        "ext": ext,
                        "data": base64::engine::general_purpose::STANDARD.encode(&data),
                    })),
                ));
            }
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                output.event(exit_event(Some(exit_status), None, None, None));
            }
            Some(ChannelMsg::ExitSignal {
                signal_name: sig,
                core_dumped,
                error_message,
                ..
            }) => {
                output.event(exit_event(
                    None,
                    Some(signal_name(&sig)),
                    Some(core_dumped),
                    Some(error_message),
                ));
            }
            Some(ChannelMsg::Success) => {
                if let Some(tx) = replies.lock().unwrap().pop_front() {
                    let _ = tx.send(true);
                }
            }
            Some(ChannelMsg::Failure) => {
                if let Some(tx) = replies.lock().unwrap().pop_front() {
                    let _ = tx.send(false);
                }
            }
            Some(_) => {}
        }
    }
    // Fail requests still waiting for a reply.
    replies.lock().unwrap().clear();
    output.finish(None);
}
