//! An activated SSH channel as a byte stream (CONTRACTS 2.1): output and events go
//! to the frontend, channel requests wait for the server's reply.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use base64::Engine;
use bytes::Bytes;
use futures::FutureExt;
use russh::client::Msg;
use russh::{Channel, ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Sig};
use tokio::sync::oneshot;

use crate::error::{Error, Result};
use crate::stream::{ByteStream, MAX_CHUNK, StreamEvent, StreamOutput};

/// Terminal modes are not sent (the npm binding did not send any either).
const NO_MODES: &[(russh::Pty, u32)] = &[];

pub struct SshChannel {
    write: ChannelWriteHalf<Msg>,
    /// Pending `want_reply` requests, answered in order (RFC 4254 5.4).
    replies: Arc<Mutex<VecDeque<oneshot::Sender<bool>>>>,
    request_lock: tokio::sync::Mutex<()>,
    output: Arc<StreamOutput>,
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

impl SshChannel {
    /// Starts pumping the channel's output; `on_end` runs once it is closed.
    pub fn spawn(
        channel: Channel<Msg>,
        output: Arc<StreamOutput>,
        on_end: impl FnOnce() + Send + 'static,
    ) -> Arc<Self> {
        let (read, write) = channel.split();
        let replies: Arc<Mutex<VecDeque<oneshot::Sender<bool>>>> = Default::default();
        let this = Arc::new(Self {
            write,
            replies: replies.clone(),
            request_lock: tokio::sync::Mutex::new(()),
            output: output.clone(),
        });
        tokio::spawn(pump(read, output, replies, on_end));
        this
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

    pub fn output(&self) -> &Arc<StreamOutput> {
        &self.output
    }
}

#[async_trait]
impl ByteStream for SshChannel {
    async fn write(&self, data: Bytes) -> Result<()> {
        if self.output.is_closed() {
            return Err(Error::new("closed", "channel is closed"));
        }
        self.write.data_bytes(data).await.map_err(Error::ssh)
    }

    async fn resize(&self, cols: u32, rows: u32) -> Result<()> {
        self.window_change(cols, rows, 0, 0).await
    }

    async fn eof(&self) -> Result<()> {
        self.write.eof().await.map_err(Error::ssh)
    }

    async fn close(&self) -> Result<()> {
        if self.output.is_closed() {
            return Ok(());
        }
        // Closing is final on our side right away: OpenSSH only confirms the close
        // once the session's process is gone, which may be never. Anything the
        // server still sends for this channel is dropped by russh.
        let _ = self.write.close().await;
        self.output.close();
        Ok(())
    }

    fn ack(&self, bytes: usize) {
        self.output.credit.ack(bytes);
    }
}

async fn pump(
    mut read: ChannelReadHalf,
    output: Arc<StreamOutput>,
    replies: Arc<Mutex<VecDeque<oneshot::Sender<bool>>>>,
    on_end: impl FnOnce(),
) {
    // Returns false once the channel is finished.
    let handle = |msg: Option<ChannelMsg>| -> bool {
        match msg {
            None | Some(ChannelMsg::Close) => false,
            Some(ChannelMsg::Eof) => {
                output.event(StreamEvent::Eof);
                true
            }
            Some(ChannelMsg::ExtendedData { data, ext }) => {
                output.event(StreamEvent::ExtendedData {
                    ext,
                    data: base64::engine::general_purpose::STANDARD.encode(&data),
                });
                true
            }
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                output.event(StreamEvent::Exit {
                    code: Some(exit_status),
                    signal: None,
                    core_dumped: None,
                    error_message: None,
                });
                true
            }
            Some(ChannelMsg::ExitSignal {
                signal_name: sig,
                core_dumped,
                error_message,
                ..
            }) => {
                output.event(StreamEvent::Exit {
                    code: None,
                    signal: Some(signal_name(&sig)),
                    core_dumped: Some(core_dumped),
                    error_message: Some(error_message),
                });
                true
            }
            Some(ChannelMsg::Success) => {
                if let Some(tx) = replies.lock().unwrap().pop_front() {
                    let _ = tx.send(true);
                }
                true
            }
            Some(ChannelMsg::Failure) => {
                if let Some(tx) = replies.lock().unwrap().pop_front() {
                    let _ = tx.send(false);
                }
                true
            }
            Some(_) => true,
        }
    };

    loop {
        let msg = tokio::select! {
            m = read.wait() => m,
            _ = output.cancel.cancelled() => break,
        };
        match msg {
            Some(ChannelMsg::Data { data }) => {
                // Coalesce whatever is already queued, without waiting for more.
                let mut buf = data.to_vec();
                let mut deferred = None;
                while buf.len() < MAX_CHUNK {
                    match read.wait().now_or_never() {
                        Some(Some(ChannelMsg::Data { data })) => buf.extend_from_slice(&data),
                        Some(other) => {
                            deferred = Some(other);
                            break;
                        }
                        None => break,
                    }
                }
                output.data(buf).await;
                if let Some(msg) = deferred
                    && !handle(msg)
                {
                    break;
                }
            }
            other => {
                if !handle(other) {
                    break;
                }
            }
        }
    }
    // Fail requests still waiting for a reply.
    replies.lock().unwrap().clear();
    output.close();
    on_end();
}
