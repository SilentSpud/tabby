//! An activated channel: the browser counterpart of `crates/tabby-ssh/src/channel.rs`. Output
//! goes to the page's `onData` callback and events to `onEvent`, in the `tabby-stream` event
//! format (`{event, data?, position}`) that the russh shim's `StreamClient` reads; input comes
//! from the `stream_*` commands.
//!
//! As on the desktop there is no backpressure: russh hands every channel's data to one session
//! loop, so the pump drains the channel at once and `stream_ack` is ignored.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;

use base64::Engine;
use bytes::Bytes;
use russh::client::Msg;
use russh::{Channel, ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Sig};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::error::{Error, Result};
use crate::rt;

/// Terminal modes are not sent (as on the desktop).
const NO_MODES: &[(russh::Pty, u32)] = &[];

/// Where a channel's output goes: bytes to the data callback, JSON events to the event callback.
pub trait Output {
    fn data(&self, bytes: Vec<u8>);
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

pub struct WebChannel {
    write: Rc<ChannelWriteHalf<Msg>>,
    ops: mpsc::UnboundedSender<Op>,
    /// Pending `want_reply` requests, answered in order (RFC 4254 5.4).
    replies: Rc<RefCell<VecDeque<oneshot::Sender<bool>>>>,
    request_lock: tokio::sync::Mutex<()>,
    sink: Rc<Sink>,
    cancel: Rc<tokio::sync::Notify>,
}

pub fn signal_from_name(name: &str) -> Sig {
    match name.trim_start_matches("SIG") {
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

fn signal_name(sig: &Sig) -> String {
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

async fn run_ops(write: Rc<ChannelWriteHalf<Msg>>, mut ops: mpsc::UnboundedReceiver<Op>) {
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

async fn pump(
    mut read: ChannelReadHalf,
    sink: Rc<Sink>,
    replies: Rc<RefCell<VecDeque<oneshot::Sender<bool>>>>,
    cancel: Rc<tokio::sync::Notify>,
) {
    loop {
        let msg = tokio::select! {
            m = read.wait() => m,
            _ = cancel.notified() => break,
        };
        match msg {
            None | Some(ChannelMsg::Close) => break,
            Some(ChannelMsg::Data { data }) => sink.data(data.to_vec()),
            Some(ChannelMsg::Eof) => sink.event("end", None),
            Some(ChannelMsg::ExtendedData { data, ext }) => sink.event(
                "extendedData",
                Some(json!({
                    "ext": ext,
                    "data": base64::engine::general_purpose::STANDARD.encode(&data),
                })),
            ),
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                sink.event("exit", Some(json!({ "code": exit_status })));
            }
            Some(ChannelMsg::ExitSignal {
                signal_name: sig,
                core_dumped,
                error_message,
                ..
            }) => sink.event(
                "exit",
                Some(json!({
                    "signal": signal_name(&sig),
                    "coreDumped": core_dumped,
                    "errorMessage": error_message,
                })),
            ),
            Some(ChannelMsg::Success) => {
                if let Some(tx) = replies.borrow_mut().pop_front() {
                    let _ = tx.send(true);
                }
            }
            Some(ChannelMsg::Failure) => {
                if let Some(tx) = replies.borrow_mut().pop_front() {
                    let _ = tx.send(false);
                }
            }
            Some(_) => {}
        }
    }
    replies.borrow_mut().clear();
    sink.finish(None);
}

impl WebChannel {
    pub fn spawn(channel: Channel<Msg>, output: Rc<dyn Output>) -> Rc<Self> {
        let (read, write) = channel.split();
        let write = Rc::new(write);
        let sink = Rc::new(Sink {
            output,
            position: Cell::new(0),
            finished: Cell::new(false),
        });
        let replies: Rc<RefCell<VecDeque<oneshot::Sender<bool>>>> = Default::default();
        let cancel = Rc::new(tokio::sync::Notify::new());
        let (ops, ops_rx) = mpsc::unbounded_channel();
        rt::spawn(run_ops(write.clone(), ops_rx));
        rt::spawn(pump(read, sink.clone(), replies.clone(), cancel.clone()));
        Rc::new(Self {
            write,
            ops,
            replies,
            request_lock: tokio::sync::Mutex::new(()),
            sink,
            cancel,
        })
    }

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

    pub async fn eof(&self) -> Result<()> {
        self.op_and_wait(Op::Eof).await
    }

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

    async fn request<F>(&self, what: &str, send: F) -> Result<()>
    where
        F: Future<Output = std::result::Result<(), russh::Error>>,
    {
        let rx = {
            let _guard = self.request_lock.lock().await;
            let (tx, rx) = oneshot::channel();
            self.replies.borrow_mut().push_back(tx);
            if let Err(e) = send.await {
                self.replies.borrow_mut().pop_back();
                return Err(Error::ssh(e));
            }
            rx
        };
        match rx.await {
            Ok(true) => Ok(()),
            Ok(false) => Err(Error::new(
                "requestFailed",
                format!("Unable to request {what}"),
            )),
            Err(_) => Err(Error::closed(format!(
                "Unable to request {what}: the channel was closed"
            ))),
        }
    }

    pub async fn request_pty(
        &self,
        term: &str,
        cols: u32,
        rows: u32,
        pw: u32,
        ph: u32,
    ) -> Result<()> {
        self.request(
            "PTY",
            self.write
                .request_pty(true, term, cols, rows, pw, ph, NO_MODES),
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

    pub async fn window_change(&self, cols: u32, rows: u32, pw: u32, ph: u32) -> Result<()> {
        self.write
            .window_change(cols, rows, pw, ph)
            .await
            .map_err(Error::ssh)
    }

    pub async fn signal(&self, name: &str) -> Result<()> {
        self.write
            .signal(signal_from_name(name))
            .await
            .map_err(Error::ssh)
    }
}
