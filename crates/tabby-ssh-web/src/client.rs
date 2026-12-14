//! The browser's SSH client: the `ssh_*`, `sftp_*` and `stream_*` commands of the desktop's
//! tabby-ssh plugin (`crates/tabby-ssh/src/commands.rs`), answered here instead of over Tauri
//! IPC, so the russh shim (`plugins/tabby-tauri/src/russh`) and everything above it run unchanged.
//!
//! The connection runs over a byte stream the page opens through the connection gateway
//! ([`Host::open_socket`]); the gateway only sees ciphertext. Everything that needs the local
//! machine (agents, X11, port forwards, proxy commands) is refused with kind `unsupported`.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::{Rc, Weak};
use std::sync::Arc;
use std::time::Duration;

use futures::future::LocalBoxFuture;
use russh::client::{self, AuthResult, DisconnectReason, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{Channel, ChannelOpenFailure, MethodSet};
use russh_sftp::client::SftpSession;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::{Notify, RwLock, mpsc, oneshot};

use crate::algorithms::{self, PreferredConfig};
use crate::channel::{Output, WebChannel};
use crate::error::{Error, Result};
use crate::keys::{self, PublicKeyInfo};
use crate::rt;
use crate::sftp::{self, FileSlot};
use crate::tunnel::{BoxedDuplex, TransportSpec, http_connect, socks5_connect, split_host_port};

/// A channel nobody activated is closed after this long, as on the desktop: russh buffers its
/// data meanwhile.
pub const PENDING_CHANNEL_TIMEOUT: Duration = Duration::from_secs(60);
/// Most `ssh_ping` waits for its reply when the caller gives no limit.
pub const PING_TIMEOUT: Duration = Duration::from_secs(10);

/// What the page provides.
pub trait Host {
    /// A JSON message for the page callback `callback` (the id of a shim IPC `Channel`).
    fn emit_json(&self, callback: u32, message: Value);
    /// Bytes for the page callback `callback` (a channel's `onData`).
    fn emit_bytes(&self, callback: u32, bytes: Vec<u8>);
    /// A TCP connection to `host:port` through the connection gateway.
    fn open_socket(&self, host: String, port: u16) -> LocalBoxFuture<'static, Result<BoxedDuplex>>;
}

/// A command's result.
#[derive(Debug, PartialEq)]
pub enum Reply {
    Json(Value),
    Bytes(Vec<u8>),
}

impl Reply {
    fn ok() -> Result<Self> {
        Ok(Self::Json(Value::Null))
    }

    fn json(v: impl serde::Serialize) -> Result<Self> {
        Ok(Self::Json(serde_json::to_value(v)?))
    }
}

/// `Config` of the npm `SSHClient.connect`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectConfig {
    preferred: Option<PreferredConfig>,
    connection_timeout_seconds: Option<f64>,
    keepalive_interval_seconds: Option<f64>,
    keepalive_count_max: Option<usize>,
}

fn secs(v: Option<f64>) -> Option<Duration> {
    v.filter(|s| s.is_finite() && *s > 0.0)
        .map(Duration::from_secs_f64)
}

fn methods(set: &MethodSet) -> Vec<String> {
    set.iter().map(String::from).collect()
}

fn auth_result(r: AuthResult) -> Value {
    match r {
        AuthResult::Success => {
            json!({ "success": true, "partialSuccess": false, "remainingMethods": [] })
        }
        AuthResult::Failure {
            remaining_methods,
            partial_success,
        } => json!({
            "success": false,
            "partialSuccess": partial_success,
            "remainingMethods": methods(&remaining_methods),
        }),
    }
}

/// `KeyboardInteractiveAuthenticationState` of the npm binding, as the desktop sends it.
fn kbdi_state(r: KeyboardInteractiveAuthResponse) -> Value {
    match r {
        KeyboardInteractiveAuthResponse::Success => json!({
            "state": "success", "partialSuccess": false, "prompts": [], "remainingMethods": [],
        }),
        KeyboardInteractiveAuthResponse::Failure {
            remaining_methods,
            partial_success,
        } => json!({
            "state": "failure",
            "partialSuccess": partial_success,
            "prompts": [],
            "remainingMethods": methods(&remaining_methods),
        }),
        KeyboardInteractiveAuthResponse::InfoRequest {
            name,
            instructions,
            prompts,
        } => json!({
            "state": "infoRequest",
            "partialSuccess": false,
            "name": name,
            "instructions": instructions,
            "prompts": prompts.into_iter().map(|p| json!({ "prompt": p.prompt, "echo": p.echo })).collect::<Vec<_>>(),
            "remainingMethods": [],
        }),
    }
}

/// What the russh handler (which must be `Send`) passes to the page's side.
enum HandlerEvent {
    HostKey(PublicKeyInfo, oneshot::Sender<bool>),
    Banner(String),
    Disconnected(Option<String>),
}

pub struct Handler {
    events: mpsc::UnboundedSender<HandlerEvent>,
    /// Signalled when the host key arrives: the connection timeout stops while the user looks
    /// at the host key prompt.
    kex_reached: Arc<Notify>,
}

impl client::Handler for Handler {
    type Error = Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool> {
        self.kex_reached.notify_one();
        let (tx, rx) = oneshot::channel();
        let info = PublicKeyInfo::new(&key.public_key());
        if self.events.send(HandlerEvent::HostKey(info, tx)).is_err() {
            return Ok(false);
        }
        Ok(rx.await.unwrap_or(false))
    }

    async fn auth_banner(&mut self, banner: &str, _session: &mut client::Session) -> Result<()> {
        let _ = self.events.send(HandlerEvent::Banner(banner.to_string()));
        Ok(())
    }

    // Nothing that needs a local socket is offered, so the server has no reason to open
    // channels to us; refuse them rather than leave them dangling.
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        _channel: Channel<Msg>,
        _connected_address: &str,
        _connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        reply
            .reject(ChannelOpenFailure::AdministrativelyProhibited)
            .await;
        Ok(())
    }

    async fn server_channel_open_x11(
        &mut self,
        _channel: Channel<Msg>,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        reply
            .reject(ChannelOpenFailure::AdministrativelyProhibited)
            .await;
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        _channel: Channel<Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        reply
            .reject(ChannelOpenFailure::AdministrativelyProhibited)
            .await;
        Ok(())
    }

    async fn disconnected(&mut self, reason: DisconnectReason<Self::Error>) -> Result<()> {
        let reason = match reason {
            DisconnectReason::ReceivedDisconnect(info) => {
                Some(format!("{:?}: {}", info.reason_code, info.message))
            }
            DisconnectReason::Error(e) => Some(e.message),
        };
        let _ = self.events.send(HandlerEvent::Disconnected(reason));
        Ok(())
    }
}

struct ClientShared {
    id: u32,
    on_event: u32,
    disconnected: Cell<bool>,
}

struct Client {
    shared: Rc<ClientShared>,
    handle: RwLock<client::Handle<Handler>>,
}

struct Pending {
    client_id: u32,
    channel: Channel<Msg>,
}

struct Stream {
    client_id: u32,
    channel: Rc<WebChannel>,
}

struct Sftp {
    client_id: u32,
    session: Rc<SftpSession>,
}

struct File {
    sftp_id: u32,
    file: FileSlot,
}

#[derive(Default)]
struct State {
    clients: HashMap<u32, Rc<Client>>,
    pending: HashMap<u32, Pending>,
    streams: HashMap<u32, Stream>,
    replies: HashMap<u64, oneshot::Sender<bool>>,
    keys: HashMap<u32, Arc<PrivateKey>>,
    sftp: HashMap<u32, Sftp>,
    files: HashMap<u32, File>,
}

/// Sends a channel's output to its page callbacks.
struct CallbackOutput {
    host: Rc<dyn Host>,
    on_data: u32,
    on_event: u32,
}

impl Output for CallbackOutput {
    fn data(&self, bytes: Vec<u8>) {
        self.host.emit_bytes(self.on_data, bytes);
    }

    fn event(&self, event: Value) {
        self.host.emit_json(self.on_event, event);
    }
}

fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T> {
    let v = args.get(name).cloned().unwrap_or(Value::Null);
    serde_json::from_value(v).map_err(|e| Error::invalid(format!("argument {name}: {e}")))
}

pub struct WebSsh {
    host: Rc<dyn Host>,
    state: RefCell<State>,
    next_id: Cell<u32>,
    next_request: Cell<u64>,
    me: Weak<WebSsh>,
}

impl WebSsh {
    pub fn new(host: Rc<dyn Host>) -> Rc<Self> {
        Rc::new_cyclic(|me| Self {
            host,
            state: RefCell::default(),
            next_id: Cell::new(0),
            next_request: Cell::new(0),
            me: me.clone(),
        })
    }

    fn id(&self) -> u32 {
        self.next_id.set(self.next_id.get() + 1);
        self.next_id.get()
    }

    /// Runs `cmd` with the JSON `args`; `body` is the raw payload of `stream_write` and
    /// `sftp_file_write`.
    pub async fn invoke(&self, cmd: &str, args: Value, body: Option<Vec<u8>>) -> Result<Reply> {
        let a = &args;
        let body = || {
            body.clone()
                .ok_or_else(|| Error::invalid(format!("{cmd} needs a body")))
        };
        match cmd {
            "ssh_is_pageant_running" => Reply::json(false),
            "ssh_key_parse" => Reply::json(self.key_parse(
                &arg::<String>(a, "data")?,
                arg::<Option<String>>(a, "passphrase")?,
            )?),
            "ssh_key_free" => {
                self.state.borrow_mut().keys.remove(&arg(a, "keyId")?);
                Reply::ok()
            }
            "ssh_connect" => {
                let client_id = self
                    .connect(
                        arg(a, "transport")?,
                        arg::<Option<ConnectConfig>>(a, "config")?.unwrap_or_default(),
                        arg(a, "onEvent")?,
                    )
                    .await?;
                Reply::json(json!({ "clientId": client_id }))
            }
            "ssh_reply" => {
                let tx = self
                    .state
                    .borrow_mut()
                    .replies
                    .remove(&arg(a, "requestId")?)
                    .ok_or_else(|| {
                        Error::not_found("request", arg::<u64>(a, "requestId").unwrap_or_default())
                    })?;
                let _ = tx.send(arg::<Value>(a, "payload")?.as_bool() == Some(true));
                Reply::ok()
            }
            "ssh_disconnect" => {
                self.disconnect(arg(a, "clientId")?).await?;
                Reply::ok()
            }
            "ssh_ping" => {
                let timeout = arg::<Option<u64>>(a, "timeoutMs")?
                    .filter(|&t| t > 0)
                    .map_or(PING_TIMEOUT, Duration::from_millis);
                let ms = self.ping(arg(a, "clientId")?, timeout).await?;
                Reply::json(json!({ "ms": ms }))
            }
            "ssh_auth_none" => {
                let c = self.client(arg(a, "clientId")?)?;
                let r = c
                    .handle
                    .write()
                    .await
                    .authenticate_none(arg::<String>(a, "username")?)
                    .await?;
                Ok(Reply::Json(auth_result(r)))
            }
            "ssh_auth_password" => {
                let c = self.client(arg(a, "clientId")?)?;
                let r = c
                    .handle
                    .write()
                    .await
                    .authenticate_password(
                        arg::<String>(a, "username")?,
                        arg::<String>(a, "password")?,
                    )
                    .await?;
                Ok(Reply::Json(auth_result(r)))
            }
            "ssh_auth_publickey" => {
                let r = self
                    .auth_publickey(
                        arg(a, "clientId")?,
                        &arg::<String>(a, "username")?,
                        arg(a, "keyId")?,
                        arg::<Option<String>>(a, "hashAlgorithm")?,
                    )
                    .await?;
                Ok(Reply::Json(auth_result(r)))
            }
            "ssh_auth_keyboard_interactive_start" => {
                let c = self.client(arg(a, "clientId")?)?;
                let r = c
                    .handle
                    .write()
                    .await
                    .authenticate_keyboard_interactive_start(
                        arg::<String>(a, "username")?,
                        None::<String>,
                    )
                    .await?;
                Ok(Reply::Json(kbdi_state(r)))
            }
            "ssh_auth_keyboard_interactive_respond" => {
                let c = self.client(arg(a, "clientId")?)?;
                let r = c
                    .handle
                    .write()
                    .await
                    .authenticate_keyboard_interactive_respond(arg::<Vec<String>>(a, "responses")?)
                    .await?;
                Ok(Reply::Json(kbdi_state(r)))
            }
            "ssh_auth_agent" | "ssh_agent_connect" | "ssh_agent_identities" => Err(Error::unsupported("An SSH agent")),
            "ssh_open_session_channel" => {
                let client_id = arg(a, "clientId")?;
                let ch = self
                    .client(client_id)?
                    .handle
                    .read()
                    .await
                    .channel_open_session()
                    .await?;
                Reply::json(json!({ "channel": self.add_pending(client_id, ch) }))
            }
            "ssh_open_direct_tcpip" => {
                let client_id = arg(a, "clientId")?;
                let ch = self
                    .client(client_id)?
                    .handle
                    .read()
                    .await
                    .channel_open_direct_tcpip(
                        arg::<String>(a, "addressToConnectTo")?,
                        arg::<u32>(a, "portToConnectTo")?,
                        arg::<String>(a, "originatorAddress")?,
                        arg::<u32>(a, "originatorPort")?,
                    )
                    .await?;
                Reply::json(json!({ "channel": self.add_pending(client_id, ch) }))
            }
            "ssh_tcpip_forward"
            | "ssh_cancel_tcpip_forward"
            | "ssh_forward_start"
            | "ssh_forward_stop" => Err(Error::unsupported("Port forwarding")),
            "ssh_channel_activate" => {
                let id = self.channel_activate(
                    arg(a, "channel")?,
                    arg(a, "onData")?,
                    arg(a, "onEvent")?,
                )?;
                Reply::json(json!({ "id": id }))
            }
            "ssh_channel_drop" => {
                let p = self.take_pending(arg(a, "channel")?)?;
                let _ = p.channel.close().await;
                Reply::ok()
            }
            "ssh_channel_bridge" => {
                Err(Error::unsupported("Connecting a channel to a local socket"))
            }
            "ssh_channel_request_pty" => {
                let ch = self.stream(arg(a, "id")?)?;
                ch.request_pty(
                    &arg::<String>(a, "term")?,
                    arg(a, "cols")?,
                    arg(a, "rows")?,
                    arg::<Option<u32>>(a, "pixWidth")?.unwrap_or(0),
                    arg::<Option<u32>>(a, "pixHeight")?.unwrap_or(0),
                )
                .await?;
                Reply::ok()
            }
            "ssh_channel_request_shell" => {
                self.stream(arg(a, "id")?)?.request_shell().await?;
                Reply::ok()
            }
            "ssh_channel_request_exec" => {
                self.stream(arg(a, "id")?)?
                    .request_exec(&arg::<String>(a, "command")?)
                    .await?;
                Reply::ok()
            }
            "ssh_channel_request_subsystem" => {
                self.stream(arg(a, "id")?)?
                    .request_subsystem(&arg::<String>(a, "name")?)
                    .await?;
                Reply::ok()
            }
            "ssh_channel_request_env" => {
                let ok = self
                    .stream(arg(a, "id")?)?
                    .request_env(&arg::<String>(a, "name")?, &arg::<String>(a, "value")?)
                    .await?;
                Reply::json(ok)
            }
            "ssh_channel_request_x11" => Err(Error::unsupported("X11 forwarding")),
            "ssh_channel_request_agent_forwarding" => Err(Error::unsupported("Agent forwarding")),
            "ssh_channel_window_change" => {
                self.stream(arg(a, "id")?)?
                    .window_change(
                        arg(a, "cols")?,
                        arg(a, "rows")?,
                        arg::<Option<u32>>(a, "pixWidth")?.unwrap_or(0),
                        arg::<Option<u32>>(a, "pixHeight")?.unwrap_or(0),
                    )
                    .await?;
                Reply::ok()
            }
            "ssh_channel_signal" => {
                self.stream(arg(a, "id")?)?
                    .signal(&arg::<String>(a, "signal")?)
                    .await?;
                Reply::ok()
            }
            "stream_write" => {
                self.stream(arg(a, "id")?)?.write(body()?).await?;
                Reply::ok()
            }
            "stream_end" => {
                self.stream(arg(a, "id")?)?.eof().await?;
                Reply::ok()
            }
            "stream_resize" => {
                let ch = self.stream(arg(a, "id")?)?;
                ch.resize(arg(a, "cols")?, arg(a, "rows")?)?;
                Reply::ok()
            }
            // SSH channels have no flow control (see channel.rs)
            "stream_ack" => Reply::ok(),
            "stream_close" | "stream_kill" => {
                let id: u32 = arg(a, "id")?;
                if let Some(s) = self.state.borrow_mut().streams.remove(&id) {
                    s.channel.close();
                }
                Reply::ok()
            }
            "sftp_start" => {
                let sftp_id = self
                    .sftp_start(
                        arg(a, "channel")?,
                        arg::<Option<String>>(a, "serverCommand")?.as_deref(),
                        arg(a, "onEvent")?,
                    )
                    .await?;
                Reply::json(json!({ "sftpId": sftp_id }))
            }
            "sftp_close" => {
                let id: u32 = arg(a, "sftpId")?;
                let entry = self.forget_sftp(id);
                if let Some(e) = entry {
                    e.session.close().await?;
                }
                Reply::ok()
            }
            "sftp_read_dir" => {
                Reply::json(sftp::read_dir(&*self.sftp(a)?, &arg::<String>(a, "path")?).await?)
            }
            "sftp_stat" => {
                Reply::json(sftp::stat(&*self.sftp(a)?, &arg::<String>(a, "path")?).await?)
            }
            "sftp_lstat" => {
                Reply::json(sftp::lstat(&*self.sftp(a)?, &arg::<String>(a, "path")?).await?)
            }
            "sftp_mkdir" => {
                self.sftp(a)?.create_dir(arg::<String>(a, "path")?).await?;
                Reply::ok()
            }
            "sftp_rmdir" => {
                self.sftp(a)?.remove_dir(arg::<String>(a, "path")?).await?;
                Reply::ok()
            }
            "sftp_unlink" => {
                self.sftp(a)?.remove_file(arg::<String>(a, "path")?).await?;
                Reply::ok()
            }
            "sftp_rename" => {
                self.sftp(a)?
                    .rename(arg::<String>(a, "src")?, arg::<String>(a, "dst")?)
                    .await?;
                Reply::ok()
            }
            "sftp_chmod" => {
                sftp::chmod(&*self.sftp(a)?, &arg::<String>(a, "path")?, arg(a, "mode")?).await?;
                Reply::ok()
            }
            "sftp_readlink" => {
                Reply::json(self.sftp(a)?.read_link(arg::<String>(a, "path")?).await?)
            }
            "sftp_symlink" => {
                sftp::symlink(
                    &*self.sftp(a)?,
                    &arg::<String>(a, "target")?,
                    &arg::<String>(a, "linkPath")?,
                )
                .await?;
                Reply::ok()
            }
            "sftp_realpath" => Reply::json(
                self.sftp(a)?
                    .canonicalize(arg::<String>(a, "path")?)
                    .await?,
            ),
            "sftp_open" => {
                let sftp_id: u32 = arg(a, "sftpId")?;
                let file = sftp::open(
                    &*self.sftp(a)?,
                    &arg::<String>(a, "path")?,
                    arg(a, "mode")?,
                    arg(a, "permissions")?,
                )
                .await?;
                let file_id = self.id();
                self.state.borrow_mut().files.insert(
                    file_id,
                    File {
                        sftp_id,
                        file: Arc::new(tokio::sync::Mutex::new(Some(file))),
                    },
                );
                Reply::json(json!({ "fileId": file_id }))
            }
            "sftp_file_read" => {
                let slot = self.file(arg(a, "fileId")?)?;
                let mut f = slot.lock().await;
                let f = f.as_mut().ok_or_else(|| Error::closed("file is closed"))?;
                Ok(Reply::Bytes(
                    sftp::read(f, arg::<usize>(a, "length")?.max(1), arg(a, "offset")?).await?,
                ))
            }
            "sftp_file_write" => {
                let slot = self.file(arg(a, "fileId")?)?;
                let mut f = slot.lock().await;
                let f = f.as_mut().ok_or_else(|| Error::closed("file is closed"))?;
                sftp::write_all(f, &body()?).await?;
                Reply::ok()
            }
            "sftp_file_flush" => {
                use tokio::io::AsyncWriteExt;
                let slot = self.file(arg(a, "fileId")?)?;
                let mut f = slot.lock().await;
                if let Some(f) = f.as_mut() {
                    f.flush().await?;
                }
                Reply::ok()
            }
            "sftp_file_close" => {
                use tokio::io::AsyncWriteExt;
                let entry = self.state.borrow_mut().files.remove(&arg(a, "fileId")?);
                if let Some(entry) = entry {
                    let file = entry.file.lock().await.take();
                    if let Some(mut f) = file {
                        f.flush().await?;
                        f.close().await?;
                    }
                }
                Reply::ok()
            }
            other => Err(Error::new(
                "unsupported",
                format!("unknown command {other}"),
            )),
        }
    }

    // ---- keys -------------------------------------------------------------

    fn key_parse(&self, data: &str, passphrase: Option<String>) -> Result<Value> {
        let key = keys::parse_private_key(data, passphrase.as_deref())?;
        let public_key = PublicKeyInfo::new(key.public_key());
        let key_id = self.id();
        self.state.borrow_mut().keys.insert(key_id, Arc::new(key));
        Ok(
            json!({ "keyId": key_id, "algorithm": public_key.algorithm.clone(), "publicKey": public_key }),
        )
    }

    async fn auth_publickey(
        &self,
        client_id: u32,
        username: &str,
        key_id: u32,
        hash_algorithm: Option<String>,
    ) -> Result<AuthResult> {
        let key = self
            .state
            .borrow()
            .keys
            .get(&key_id)
            .cloned()
            .ok_or_else(|| Error::not_found("key", key_id))?;
        let c = self.client(client_id)?;
        let mut h = c.handle.write().await;
        let hash = match hash_algorithm.as_deref() {
            Some(name) => keys::hash_alg(Some(name))?,
            None if key.algorithm().is_rsa() => match h.best_supported_rsa_hash().await {
                Ok(Some(hash)) => hash,
                // No server-sig-algs: every current server accepts rsa-sha2-256.
                _ => Some(HashAlg::Sha256),
            },
            None => None,
        };
        Ok(
            h.authenticate_publickey(username, PrivateKeyWithHashAlg::new(key, hash))
                .await?,
        )
    }

    // ---- connection -------------------------------------------------------

    async fn open_transport(&self, spec: TransportSpec) -> Result<BoxedDuplex> {
        match spec {
            TransportSpec::Socket { address } => {
                let (host, port) = split_host_port(&address)?;
                self.host.open_socket(host, port).await
            }
            TransportSpec::SshChannel { channel } => {
                Ok(Box::new(self.take_pending(channel)?.channel.into_stream()))
            }
            TransportSpec::SocksProxy {
                proxy_host,
                proxy_port,
                target_host,
                target_port,
                auth,
            } => {
                let mut s = self.host.open_socket(proxy_host, proxy_port).await?;
                socks5_connect(&mut s, &target_host, target_port, auth.as_ref()).await?;
                Ok(s)
            }
            TransportSpec::HttpProxy {
                proxy_host,
                proxy_port,
                target_host,
                target_port,
            } => {
                let mut s = self.host.open_socket(proxy_host, proxy_port).await?;
                http_connect(&mut s, &target_host, target_port).await?;
                Ok(s)
            }
            TransportSpec::Command { .. } => Err(Error::unsupported("A proxy command")),
        }
    }

    async fn connect(
        &self,
        transport: TransportSpec,
        config: ConnectConfig,
        on_event: u32,
    ) -> Result<u32> {
        let id = self.id();
        let shared = Rc::new(ClientShared {
            id,
            on_event,
            disconnected: Cell::new(false),
        });
        let (tx, rx) = mpsc::unbounded_channel();
        let kex_reached = Arc::new(Notify::new());
        let handler = Handler {
            events: tx,
            kex_reached: kex_reached.clone(),
        };
        rt::spawn(Self::forward_events(self.me.clone(), shared.clone(), rx));

        // Keepalives are ours (see `keepalive`): russh's own need tokio's timer.
        let ssh_config = Arc::new(client::Config {
            preferred: algorithms::preferred(&config.preferred.unwrap_or_default()),
            window_size: sftp::CHANNEL_WINDOW,
            ..Default::default()
        });
        let connect = async {
            let stream = self.open_transport(transport).await?;
            client::connect_stream(ssh_config, stream, handler).await
        };
        let handle = match secs(config.connection_timeout_seconds) {
            None => connect.await?,
            Some(timeout) => {
                let timer = async {
                    tokio::select! {
                        _ = rt::sleep(timeout) => {}
                        // Stop counting once the server has shown its host key.
                        _ = kex_reached.notified() => std::future::pending::<()>().await,
                    }
                };
                tokio::select! {
                    r = connect => r?,
                    _ = timer => return Err(Error::new("timeout", "Connection timed out")),
                }
            }
        };
        if shared.disconnected.get() {
            return Err(Error::closed("The server closed the connection"));
        }
        let client = Rc::new(Client {
            shared,
            handle: RwLock::new(handle),
        });
        self.state.borrow_mut().clients.insert(id, client.clone());
        if let Some(interval) = secs(config.keepalive_interval_seconds) {
            rt::spawn(Self::keepalive(
                self.me.clone(),
                Rc::downgrade(&client),
                interval,
                config.keepalive_count_max.unwrap_or(3),
            ));
        }
        Ok(id)
    }

    /// Passes the handler's events to the page until the session ends.
    async fn forward_events(
        me: Weak<Self>,
        shared: Rc<ClientShared>,
        mut rx: mpsc::UnboundedReceiver<HandlerEvent>,
    ) {
        while let Some(event) = rx.recv().await {
            let Some(me) = me.upgrade() else { return };
            match event {
                HandlerEvent::HostKey(key, reply) => {
                    me.next_request.set(me.next_request.get() + 1);
                    let request_id = me.next_request.get();
                    me.state.borrow_mut().replies.insert(request_id, reply);
                    me.emit_client(
                        &shared,
                        "hostKey",
                        json!({ "requestId": request_id, "key": key }),
                    );
                }
                HandlerEvent::Banner(message) => {
                    me.emit_client(&shared, "banner", json!({ "message": message }))
                }
                HandlerEvent::Disconnected(reason) => me.emit_disconnect(&shared, reason),
            }
        }
        // The handler is gone, so the session is over even if russh said nothing.
        if let Some(me) = me.upgrade() {
            me.emit_disconnect(&shared, None);
        }
    }

    /// Pings every `interval`; disconnects after `max` unanswered pings (0: never).
    async fn keepalive(me: Weak<Self>, client: Weak<Client>, interval: Duration, max: usize) {
        let mut missed = 0;
        loop {
            rt::sleep(interval).await;
            let Some(c) = client.upgrade() else { return };
            if c.shared.disconnected.get() {
                return;
            }
            let ping = async {
                let h = c.handle.read().await;
                h.send_ping().await
            };
            match rt::timeout(interval, ping).await {
                Some(Ok(())) => missed = 0,
                Some(Err(_)) => return,
                None => {
                    missed += 1;
                    if max != 0 && missed >= max {
                        if let Some(me) = me.upgrade() {
                            me.emit_disconnect(
                                &c.shared,
                                Some("The server stopped answering keepalives".into()),
                            );
                        }
                        let _ = c
                            .handle
                            .read()
                            .await
                            .disconnect(russh::Disconnect::ByApplication, "", "en")
                            .await;
                        return;
                    }
                }
            }
        }
    }

    fn emit_client(&self, shared: &ClientShared, event: &str, data: Value) {
        self.host.emit_json(
            shared.on_event,
            json!({ "clientId": shared.id, "event": event, "data": data }),
        );
    }

    fn emit_disconnect(&self, shared: &ClientShared, reason: Option<String>) {
        if shared.disconnected.replace(true) {
            return;
        }
        self.emit_client(shared, "disconnect", json!({ "reason": reason }));
        self.remove_client(shared.id);
    }

    /// Forgets everything belonging to a client once it has disconnected.
    fn remove_client(&self, id: u32) {
        let mut s = self.state.borrow_mut();
        s.clients.remove(&id);
        s.pending.retain(|_, p| p.client_id != id);
        let streams: Vec<u32> = s
            .streams
            .iter()
            .filter(|(_, x)| x.client_id == id)
            .map(|(k, _)| *k)
            .collect();
        // Their pumps end with the session; closing here just makes sure `closed` is sent.
        for k in streams {
            if let Some(x) = s.streams.remove(&k) {
                x.channel.close();
            }
        }
        let sftp: Vec<u32> = s
            .sftp
            .iter()
            .filter(|(_, x)| x.client_id == id)
            .map(|(k, _)| *k)
            .collect();
        for k in &sftp {
            s.sftp.remove(k);
        }
        s.files.retain(|_, f| !sftp.contains(&f.sftp_id));
    }

    async fn disconnect(&self, client_id: u32) -> Result<()> {
        let Ok(client) = self.client(client_id) else {
            return Ok(());
        };
        let r = client
            .handle
            .read()
            .await
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        self.emit_disconnect(&client.shared, None);
        match r {
            Ok(()) | Err(russh::Error::SendError) => Ok(()),
            Err(e) => Err(Error::ssh(e)),
        }
    }

    /// Round trip of a `keepalive@openssh.com` request, in milliseconds (as the desktop app's).
    async fn ping(&self, client_id: u32, timeout: Duration) -> Result<f64> {
        let c = self.client(client_id)?;
        let handle = c.handle.read().await;
        let started = rt::now_ms();
        let reply = rt::timeout(timeout, handle.send_ping()).await;
        let elapsed = rt::now_ms() - started;
        // russh's send_ping also returns Ok when the connection drops before the reply comes
        let closed = || handle.is_closed() || c.shared.disconnected.get();
        match reply {
            None => Err(Error::new("timeout", "The server did not answer in time")),
            Some(Err(russh::Error::SendError)) => Err(Error::new("closed", "The connection is closed")),
            Some(Err(e)) => Err(Error::ssh(e)),
            Some(Ok(())) if closed() => Err(Error::new("closed", "The connection is closed")),
            Some(Ok(())) => Ok(elapsed.max(0.0)),
        }
    }

    fn client(&self, id: u32) -> Result<Rc<Client>> {
        self.state
            .borrow()
            .clients
            .get(&id)
            .cloned()
            .ok_or_else(|| Error::not_found("SSH client", id))
    }

    // ---- channels ---------------------------------------------------------

    fn add_pending(&self, client_id: u32, channel: Channel<Msg>) -> u32 {
        let id = self.id();
        self.state
            .borrow_mut()
            .pending
            .insert(id, Pending { client_id, channel });
        let me = self.me.clone();
        rt::spawn(async move {
            rt::sleep(PENDING_CHANNEL_TIMEOUT).await;
            let expired = me
                .upgrade()
                .and_then(|m| m.state.borrow_mut().pending.remove(&id));
            if let Some(p) = expired {
                log::warn!("closing channel {id}: it was never activated");
                let _ = p.channel.close().await;
            }
        });
        id
    }

    fn take_pending(&self, id: u32) -> Result<Pending> {
        self.state
            .borrow_mut()
            .pending
            .remove(&id)
            .ok_or_else(|| Error::not_found("pending channel", id))
    }

    fn channel_activate(&self, channel: u32, on_data: u32, on_event: u32) -> Result<u32> {
        let pending = self.take_pending(channel)?;
        let output = Rc::new(CallbackOutput {
            host: self.host.clone(),
            on_data,
            on_event,
        });
        let id = self.id();
        let ch = WebChannel::spawn(pending.channel, output);
        self.state.borrow_mut().streams.insert(
            id,
            Stream {
                client_id: pending.client_id,
                channel: ch,
            },
        );
        Ok(id)
    }

    fn stream(&self, id: u32) -> Result<Rc<WebChannel>> {
        let mut s = self.state.borrow_mut();
        match s.streams.get(&id) {
            Some(x) if !x.channel.is_finished() => Ok(x.channel.clone()),
            Some(_) => {
                s.streams.remove(&id);
                Err(Error::closed("The stream is closed"))
            }
            None => Err(Error::not_found("stream", id)),
        }
    }

    // ---- SFTP ---------------------------------------------------------------

    async fn sftp_start(
        &self,
        channel: u32,
        server_command: Option<&str>,
        on_event: u32,
    ) -> Result<u32> {
        let pending = self.take_pending(channel)?;
        let id = self.id();
        let (closed_tx, closed_rx) = oneshot::channel::<()>();
        let session = sftp::start(pending.channel, server_command, move || {
            let _ = closed_tx.send(());
        })
        .await?;
        self.state.borrow_mut().sftp.insert(
            id,
            Sftp {
                client_id: pending.client_id,
                session: Rc::new(session),
            },
        );
        let me = self.me.clone();
        let host = self.host.clone();
        rt::spawn(async move {
            let _ = closed_rx.await;
            if let Some(me) = me.upgrade() {
                me.forget_sftp(id);
            }
            host.emit_json(on_event, json!({ "event": "closed" }));
        });
        Ok(id)
    }

    fn forget_sftp(&self, id: u32) -> Option<Sftp> {
        let mut s = self.state.borrow_mut();
        s.files.retain(|_, f| f.sftp_id != id);
        s.sftp.remove(&id)
    }

    fn sftp(&self, args: &Value) -> Result<Rc<SftpSession>> {
        let id: u32 = arg(args, "sftpId")?;
        self.state
            .borrow()
            .sftp
            .get(&id)
            .map(|e| e.session.clone())
            .ok_or_else(|| Error::not_found("SFTP session", id))
    }

    fn file(&self, id: u32) -> Result<FileSlot> {
        self.state
            .borrow()
            .files
            .get(&id)
            .map(|e| e.file.clone())
            .ok_or_else(|| Error::not_found("SFTP file", id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kbdi_states_match_the_desktop_shape() {
        let v = kbdi_state(KeyboardInteractiveAuthResponse::InfoRequest {
            name: "n".into(),
            instructions: "i".into(),
            prompts: vec![russh::client::Prompt {
                prompt: "Code: ".into(),
                echo: false,
            }],
        });
        assert_eq!(v["state"], "infoRequest");
        assert_eq!(
            v["prompts"][0],
            json!({ "prompt": "Code: ", "echo": false })
        );
        let v = auth_result(AuthResult::Failure {
            remaining_methods: MethodSet::empty(),
            partial_success: true,
        });
        assert_eq!(
            v,
            json!({ "success": false, "partialSuccess": true, "remainingMethods": [] })
        );
    }

    #[test]
    fn transport_specs_from_the_shim() {
        let spec: TransportSpec = arg(
            &json!({ "t": { "kind": "socket", "address": "[::1]:2222" } }),
            "t",
        )
        .unwrap();
        assert_eq!(
            spec,
            TransportSpec::Socket {
                address: "[::1]:2222".into()
            }
        );
    }
}
