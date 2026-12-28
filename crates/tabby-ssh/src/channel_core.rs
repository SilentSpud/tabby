//! The part of an activated channel shared with the browser build (crates/tabby-ssh-web
//! compiles this file too): channel requests and the pump that drains the channel.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::{Arc, Mutex};

use base64::Engine;
use russh::client::Msg;
use russh::{ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Sig};
use serde_json::{Value, json};
use tokio::sync::oneshot;

use crate::error::{Error, Result};

/// Terminal modes are not sent (the npm binding did not send any either).
const NO_MODES: &[(russh::Pty, u32)] = &[];

/// Pending `want_reply` requests, answered in order (RFC 4254 5.4).
pub type Replies = Arc<Mutex<VecDeque<oneshot::Sender<bool>>>>;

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

fn signal_from_name(name: &str) -> Sig {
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

/// Channel requests; the replies come back through [`pump`].
pub struct ChannelRequests {
    write: Arc<ChannelWriteHalf<Msg>>,
    replies: Replies,
    lock: tokio::sync::Mutex<()>,
}

impl ChannelRequests {
    /// `replies` must be the queue given to the channel's [`pump`].
    pub fn new(write: Arc<ChannelWriteHalf<Msg>>, replies: Replies) -> Self {
        Self {
            write,
            replies,
            lock: tokio::sync::Mutex::new(()),
        }
    }

    /// Sends a `want_reply` request and waits for the server's answer.
    async fn request<F>(&self, what: &str, send: F) -> Result<()>
    where
        F: Future<Output = std::result::Result<(), russh::Error>>,
    {
        let rx = {
            let _guard = self.lock.lock().await;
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
            Ok(false) => Err(Error::new(
                "requestFailed",
                format!("Unable to request {what}"),
            )),
            Err(_) => Err(Error::new(
                "closed",
                format!("Unable to request {what}: the channel was closed"),
            )),
        }
    }

    /// Requests a PTY with no terminal modes; fails with `requestFailed` if the server refuses.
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

    /// Starts the user's login shell.
    pub async fn request_shell(&self) -> Result<()> {
        self.request("shell", self.write.request_shell(true)).await
    }

    /// Runs `command` in place of a shell.
    pub async fn request_exec(&self, command: &str) -> Result<()> {
        self.request("exec", self.write.exec(true, command.as_bytes().to_vec()))
            .await
    }

    /// Starts a subsystem such as `sftp`.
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

    /// Asks the server to forward X11; `auth_cookie` is what it hands to X clients on its side.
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

    /// Asks the server to forward the authentication agent.
    pub async fn request_agent_forwarding(&self) -> Result<()> {
        self.request("agent forwarding", self.write.agent_forward(true))
            .await
    }

    /// Reports a new terminal size; no reply is expected.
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

    /// Sends a signal by name, with or without `SIG`; unknown names go as they are.
    pub async fn signal(&self, name: &str) -> Result<()> {
        self.write
            .signal(signal_from_name(name))
            .await
            .map_err(Error::ssh)
    }
}

/// How the remote command ended.
pub enum Exit {
    Status(u32),
    Signal {
        signal: String,
        core_dumped: bool,
        error_message: String,
    },
}

/// Where [`pump`] sends the channel's output.
pub trait ChannelOutput {
    /// Bytes on the main data stream.
    fn data(&self, data: Vec<u8>);
    /// An event such as `end` or `extendedData`.
    fn emit(&self, event: &'static str, data: Option<Value>);
    /// The server's exit status or signal.
    fn exit(&self, exit: Exit);
    /// The channel is gone.
    fn closed(&self);
}

/// Drains the channel at once, never waiting for the consumer: russh hands every channel's
/// data to one session loop, which a slow reader would stall.
pub async fn pump(
    mut read: ChannelReadHalf,
    output: impl ChannelOutput,
    replies: Replies,
    cancelled: impl Future<Output = ()>,
) {
    let mut cancelled = std::pin::pin!(cancelled);
    loop {
        let msg = tokio::select! {
            m = read.wait() => m,
            _ = &mut cancelled => break,
        };
        match msg {
            None | Some(ChannelMsg::Close) => break,
            Some(ChannelMsg::Data { data }) => output.data(data.to_vec()),
            Some(ChannelMsg::Eof) => output.emit("end", None),
            Some(ChannelMsg::ExtendedData { data, ext }) => output.emit(
                "extendedData",
                Some(json!({
                    "ext": ext,
                    "data": base64::engine::general_purpose::STANDARD.encode(&data),
                })),
            ),
            Some(ChannelMsg::ExitStatus { exit_status }) => output.exit(Exit::Status(exit_status)),
            Some(ChannelMsg::ExitSignal {
                signal_name: sig,
                core_dumped,
                error_message,
                ..
            }) => output.exit(Exit::Signal {
                signal: signal_name(&sig),
                core_dumped,
                error_message,
            }),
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
    output.closed();
}
