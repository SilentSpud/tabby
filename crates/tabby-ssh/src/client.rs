//! The SSH client core: connections, authentication, channels, forwards, agent
//! streams and SFTP, keyed by numeric ids. Independent of Tauri; `commands.rs`
//! wraps it in commands and the integration tests drive it directly.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use russh::client::{self, AuthResult, DisconnectReason, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::agent::client::AgentClient;
use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{Channel, MethodSet};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;
use tokio::sync::{Notify, RwLock, oneshot};
use tokio_util::sync::CancellationToken;

use crate::agent::{self, AgentSpec};
use crate::algorithms::{self, PreferredConfig};
use crate::channel::SshChannel;
use crate::error::{Error, Result};
use crate::forward::{self, BridgeTarget, ForwardKind, ForwardStarted};
use crate::keys::{self, PublicKeyInfo};
use crate::sftp::{self, FileSlot, SftpDirEntry, SftpMetadata};
use crate::transport::{self, BoxedDuplex, TransportSpec};
use tabby_stream::{IoOptions, StreamRegistry, StreamSink};

/// Receives JSON events (client and SFTP events; the app adapts a `tauri::ipc::Channel`).
pub type EventSink<E> = Arc<dyn Fn(E) + Send + Sync>;

/// A channel the server opened (or we opened) that the frontend has not yet
/// activated is closed after this long: russh buffers its data meanwhile, and a
/// full buffer would stall the whole connection.
pub const PENDING_CHANNEL_TIMEOUT: Duration = Duration::from_secs(60);

/// `Config` of the npm `SSHClient.connect`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectConfig {
    pub preferred: Option<PreferredConfig>,
    pub connection_timeout_seconds: Option<f64>,
    pub keepalive_interval_seconds: Option<f64>,
    pub keepalive_count_max: Option<usize>,
}

/// Per-client events (`onEvent` of `ssh_connect`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(
    tag = "event",
    content = "data",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClientEvent {
    /// Answer with `ssh_reply(clientId, requestId, accept: boolean)`.
    HostKey { request_id: u64, key: PublicKeyInfo },
    Banner { message: String },
    Disconnect { reason: Option<String> },
    /// `channel` is a pending channel id: activate, bridge or drop it.
    X11ChannelOpen {
        channel: u32,
        client_address: String,
        client_port: u32,
    },
    TcpChannelOpen {
        channel: u32,
        target_address: String,
        target_port: u32,
        client_address: String,
        client_port: u32,
    },
    AgentChannelOpen { channel: u32 },
    /// A connection on a local/dynamic forward was tunnelled.
    ForwardConnection {
        forward_id: u32,
        client_address: String,
        client_port: u16,
        target_address: String,
        target_port: u16,
    },
    ForwardError { forward_id: u32, message: String },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClientEventEnvelope {
    pub client_id: u32,
    #[serde(flatten)]
    pub event: ClientEvent,
}

/// `SshAuthResult` of the npm binding.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuthResultInfo {
    pub success: bool,
    pub partial_success: bool,
    pub remaining_methods: Vec<String>,
}

fn methods(set: &MethodSet) -> Vec<String> {
    set.iter().map(String::from).collect()
}

impl From<AuthResult> for AuthResultInfo {
    fn from(r: AuthResult) -> Self {
        match r {
            AuthResult::Success => Self {
                success: true,
                partial_success: false,
                remaining_methods: vec![],
            },
            AuthResult::Failure {
                remaining_methods,
                partial_success,
            } => Self {
                success: false,
                partial_success,
                remaining_methods: methods(&remaining_methods),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PromptInfo {
    pub prompt: String,
    pub echo: bool,
}

/// `KeyboardInteractiveAuthenticationState` of the npm binding.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbdiState {
    /// `success`, `failure` or `infoRequest`
    pub state: &'static str,
    pub partial_success: bool,
    pub name: Option<String>,
    pub instructions: Option<String>,
    pub prompts: Vec<PromptInfo>,
    pub remaining_methods: Vec<String>,
}

impl From<KeyboardInteractiveAuthResponse> for KbdiState {
    fn from(r: KeyboardInteractiveAuthResponse) -> Self {
        let mut s = Self {
            state: "success",
            partial_success: false,
            name: None,
            instructions: None,
            prompts: vec![],
            remaining_methods: vec![],
        };
        match r {
            KeyboardInteractiveAuthResponse::Success => {}
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods,
                partial_success,
            } => {
                s.state = "failure";
                s.partial_success = partial_success;
                s.remaining_methods = methods(&remaining_methods);
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                s.state = "infoRequest";
                s.name = Some(name);
                s.instructions = Some(instructions);
                s.prompts = prompts
                    .into_iter()
                    .map(|p| PromptInfo {
                        prompt: p.prompt,
                        echo: p.echo,
                    })
                    .collect();
            }
        }
        s
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedKey {
    pub key_id: u32,
    pub algorithm: String,
    pub public_key: PublicKeyInfo,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum SftpEvent {
    Closed,
}

/// The page that gets a client's events; held while the client moves to another window.
struct ClientEvents {
    sink: EventSink<ClientEventEnvelope>,
    held: Option<Vec<ClientEventEnvelope>>,
}

struct ClientShared {
    id: u32,
    manager: Weak<Inner>,
    events: Mutex<ClientEvents>,
    /// Signalled when the server's host key arrives: the connection timeout
    /// stops counting while the user looks at the host key prompt.
    kex_reached: Notify,
    disconnected: AtomicBool,
}

impl ClientShared {
    fn emit(&self, event: ClientEvent) {
        let envelope = ClientEventEnvelope {
            client_id: self.id,
            event,
        };
        let mut events = self.events.lock().unwrap();
        match &mut events.held {
            Some(held) => held.push(envelope),
            None => (events.sink)(envelope),
        }
    }

    fn emit_disconnect(&self, reason: Option<String>) {
        if !self.disconnected.swap(true, Ordering::SeqCst) {
            self.emit(ClientEvent::Disconnect { reason });
            if let Some(m) = self.manager.upgrade() {
                m.remove_client(self.id);
            }
        }
    }

    fn add_pending(&self, channel: Channel<Msg>) -> Option<u32> {
        let m = self.manager.upgrade()?;
        Some(m.add_pending(self.id, channel))
    }
}

pub struct ClientHandler {
    shared: Arc<ClientShared>,
}

impl client::Handler for ClientHandler {
    type Error = Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool> {
        self.shared.kex_reached.notify_one();
        let Some(m) = self.shared.manager.upgrade() else {
            return Ok(false);
        };
        let (request_id, rx) = m.register_reply();
        self.shared.emit(ClientEvent::HostKey {
            request_id,
            key: PublicKeyInfo::new(&key.public_key()),
        });
        Ok(matches!(rx.await, Ok(v) if v.as_bool() == Some(true)))
    }

    async fn auth_banner(&mut self, banner: &str, _session: &mut client::Session) -> Result<()> {
        self.shared.emit(ClientEvent::Banner {
            message: banner.to_string(),
        });
        Ok(())
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<Msg>,
        connected_address: &str,
        connected_port: u32,
        originator_address: &str,
        originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        reply.accept().await;
        if let Some(id) = self.shared.add_pending(channel) {
            self.shared.emit(ClientEvent::TcpChannelOpen {
                channel: id,
                target_address: connected_address.to_string(),
                target_port: connected_port,
                client_address: originator_address.to_string(),
                client_port: originator_port,
            });
        }
        Ok(())
    }

    async fn server_channel_open_x11(
        &mut self,
        channel: Channel<Msg>,
        originator_address: &str,
        originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        reply.accept().await;
        if let Some(id) = self.shared.add_pending(channel) {
            self.shared.emit(ClientEvent::X11ChannelOpen {
                channel: id,
                client_address: originator_address.to_string(),
                client_port: originator_port,
            });
        }
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        reply.accept().await;
        if let Some(id) = self.shared.add_pending(channel) {
            self.shared.emit(ClientEvent::AgentChannelOpen { channel: id });
        }
        Ok(())
    }

    async fn disconnected(&mut self, reason: DisconnectReason<Self::Error>) -> Result<()> {
        let reason = match reason {
            DisconnectReason::ReceivedDisconnect(info) => {
                Some(format!("{:?}: {}", info.reason_code, info.message))
            }
            DisconnectReason::Error(e) => Some(e.message),
        };
        self.shared.emit_disconnect(reason);
        Ok(())
    }
}

struct Client {
    shared: Arc<ClientShared>,
    handle: RwLock<client::Handle<ClientHandler>>,
    /// Only for a direct socket transport: where the server was reached (mosh connects there)
    peer: Option<std::net::IpAddr>,
}

struct PendingChannel {
    client_id: u32,
    channel: Channel<Msg>,
}

struct SftpEntry {
    client_id: u32,
    session: Arc<SftpSession>,
}

struct FileEntry {
    sftp_id: u32,
    file: FileSlot,
}

struct ForwardEntry {
    client_id: u32,
    cancel: CancellationToken,
}

#[derive(Default)]
struct Inner {
    next_id: AtomicU32,
    next_request: AtomicU64,
    clients: Mutex<HashMap<u32, Arc<Client>>>,
    pending: Mutex<HashMap<u32, PendingChannel>>,
    /// Activated channels and agent connections live in the app-wide stream registry.
    streams: StreamRegistry,
    replies: Mutex<HashMap<u64, oneshot::Sender<serde_json::Value>>>,
    keys: Mutex<HashMap<u32, Arc<PrivateKey>>>,
    sftp: Mutex<HashMap<u32, SftpEntry>>,
    files: Mutex<HashMap<u32, FileEntry>>,
    forwards: Mutex<HashMap<u32, ForwardEntry>>,
}

impl Inner {
    fn id(&self) -> u32 {
        self.next_id.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn register_reply(&self) -> (u64, oneshot::Receiver<serde_json::Value>) {
        let id = self.next_request.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = oneshot::channel();
        self.replies.lock().unwrap().insert(id, tx);
        (id, rx)
    }

    fn client(&self, id: u32) -> Result<Arc<Client>> {
        self.clients
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(|| Error::not_found("SSH client", id))
    }

    fn add_pending(self: &Arc<Self>, client_id: u32, channel: Channel<Msg>) -> u32 {
        let id = self.id();
        self.pending
            .lock()
            .unwrap()
            .insert(id, PendingChannel { client_id, channel });
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(PENDING_CHANNEL_TIMEOUT).await;
            let expired = weak
                .upgrade()
                .and_then(|m| m.pending.lock().unwrap().remove(&id));
            if let Some(p) = expired {
                log::warn!("closing channel {id}: it was never activated");
                let _ = p.channel.close().await;
            }
        });
        id
    }

    fn take_pending(&self, id: u32) -> Result<PendingChannel> {
        self.pending
            .lock()
            .unwrap()
            .remove(&id)
            .ok_or_else(|| Error::not_found("pending channel", id))
    }

    fn channel(&self, id: u32) -> Result<Arc<SshChannel>> {
        self.streams
            .get_as::<SshChannel>(id)
            .map_err(|_| Error::not_found("channel", id))
    }

    fn sftp(&self, id: u32) -> Result<Arc<SftpSession>> {
        self.sftp
            .lock()
            .unwrap()
            .get(&id)
            .map(|e| e.session.clone())
            .ok_or_else(|| Error::not_found("SFTP session", id))
    }

    fn file(&self, id: u32) -> Result<FileSlot> {
        self.files
            .lock()
            .unwrap()
            .get(&id)
            .map(|e| e.file.clone())
            .ok_or_else(|| Error::not_found("SFTP file", id))
    }

    /// Forget everything belonging to a client once it has disconnected.
    fn remove_client(&self, id: u32) {
        self.clients.lock().unwrap().remove(&id);
        self.pending.lock().unwrap().retain(|_, p| p.client_id != id);
        self.forwards.lock().unwrap().retain(|_, f| {
            if f.client_id == id {
                f.cancel.cancel();
            }
            f.client_id != id
        });
        let sftp_ids: Vec<u32> = {
            let mut sftp = self.sftp.lock().unwrap();
            let ids = sftp
                .iter()
                .filter(|(_, e)| e.client_id == id)
                .map(|(k, _)| *k)
                .collect::<Vec<_>>();
            for k in &ids {
                sftp.remove(k);
            }
            ids
        };
        self.files
            .lock()
            .unwrap()
            .retain(|_, f| !sftp_ids.contains(&f.sftp_id));
        // Channel streams end on their own once the session's senders drop.
    }
}

/// The tabby-ssh state, managed by the app.
#[derive(Clone, Default)]
pub struct SshManager {
    inner: Arc<Inner>,
}

fn closed_error() -> Error {
    Error::new("closed", "The connection is closed")
}

fn secs(v: Option<f64>) -> Option<Duration> {
    v.filter(|s| s.is_finite() && *s > 0.0)
        .map(Duration::from_secs_f64)
}

impl SshManager {
    /// A manager with its own stream registry (tests).
    pub fn new() -> Self {
        Self::default()
    }

    /// A manager whose channel and agent streams live in `streams`, the app-wide registry
    /// that the `stream_*` commands use.
    pub fn with_registry(streams: StreamRegistry) -> Self {
        Self {
            inner: Arc::new(Inner {
                streams,
                ..Default::default()
            }),
        }
    }

    pub fn streams(&self) -> &StreamRegistry {
        &self.inner.streams
    }

    // ---- keys -------------------------------------------------------------

    pub fn key_parse(&self, data: &str, passphrase: Option<&str>) -> Result<ParsedKey> {
        let key = keys::parse_private_key(data, passphrase)?;
        let public_key = PublicKeyInfo::new(key.public_key());
        let key_id = self.inner.id();
        self.inner.keys.lock().unwrap().insert(key_id, Arc::new(key));
        Ok(ParsedKey {
            key_id,
            algorithm: public_key.algorithm.clone(),
            public_key,
        })
    }

    pub fn key_free(&self, key_id: u32) {
        self.inner.keys.lock().unwrap().remove(&key_id);
    }

    // ---- connection -------------------------------------------------------

    /// `SSHClient.connect`. Returns the client id.
    pub async fn connect(
        &self,
        transport: TransportSpec,
        config: ConnectConfig,
        events: EventSink<ClientEventEnvelope>,
    ) -> Result<u32> {
        let id = self.inner.id();
        let shared = Arc::new(ClientShared {
            id,
            manager: Arc::downgrade(&self.inner),
            events: Mutex::new(ClientEvents { sink: events, held: None }),
            kex_reached: Notify::new(),
            disconnected: AtomicBool::new(false),
        });
        let ssh_config = Arc::new(client::Config {
            preferred: algorithms::preferred(&config.preferred.unwrap_or_default()),
            keepalive_interval: secs(config.keepalive_interval_seconds),
            keepalive_max: config.keepalive_count_max.unwrap_or(3),
            nodelay: true,
            window_size: sftp::CHANNEL_WINDOW,
            ..Default::default()
        });
        let handler = ClientHandler {
            shared: shared.clone(),
        };
        let inner = self.inner.clone();
        let connect = async move {
            let mut peer = None;
            let stream: BoxedDuplex = match &transport {
                TransportSpec::SshChannel { channel } => {
                    Box::new(inner.take_pending(*channel)?.channel.into_stream())
                }
                TransportSpec::Socket { address } => {
                    let (host, port) = transport::split_host_port(address)?;
                    let socket = transport::tcp_connect(&host, port).await?;
                    peer = socket.peer_addr().ok().map(|a| a.ip().to_canonical());
                    Box::new(socket)
                }
                other => transport::open(other).await?,
            };
            Ok::<_, Error>((client::connect_stream(ssh_config, stream, handler).await?, peer))
        };
        let (handle, peer) = match secs(config.connection_timeout_seconds) {
            None => connect.await?,
            Some(timeout) => {
                let timer = async {
                    tokio::select! {
                        _ = tokio::time::sleep(timeout) => {}
                        // Stop counting once the server has shown its host key.
                        _ = shared.kex_reached.notified() => std::future::pending().await,
                    }
                };
                tokio::select! {
                    r = connect => r?,
                    _ = timer => return Err(Error::new("timeout", "Connection timed out")),
                }
            }
        };
        self.inner.clients.lock().unwrap().insert(
            id,
            Arc::new(Client {
                shared,
                handle: RwLock::new(handle),
                peer,
            }),
        );
        Ok(id)
    }

    /// The server's IP address, when the client connected to it directly.
    pub fn peer_address(&self, client_id: u32) -> Option<std::net::IpAddr> {
        self.inner.client(client_id).ok().and_then(|c| c.peer)
    }

    /// Answer a server callback (`ssh_reply`).
    pub fn reply(&self, request_id: u64, payload: serde_json::Value) -> Result<()> {
        let tx = self
            .inner
            .replies
            .lock()
            .unwrap()
            .remove(&request_id)
            .ok_or_else(|| Error::not_found("request", request_id))?;
        let _ = tx.send(payload);
        Ok(())
    }

    /// Hold a client's events until [`client_attach`](Self::client_attach): the connection is
    /// moving to another window.
    pub fn client_hold(&self, client_id: u32) -> Result<()> {
        let client = self.inner.client(client_id)?;
        let mut events = client.shared.events.lock().unwrap();
        events.held.get_or_insert_with(Vec::new);
        Ok(())
    }

    /// Send a client's events to `events` from now on, after replaying the ones held. `false`
    /// if the client is gone (it disconnected, possibly while held).
    pub fn client_attach(&self, client_id: u32, events: EventSink<ClientEventEnvelope>) -> bool {
        let Ok(client) = self.inner.client(client_id) else {
            return false;
        };
        let mut current = client.shared.events.lock().unwrap();
        for envelope in current.held.take().unwrap_or_default() {
            events(envelope);
        }
        current.sink = events;
        !client.shared.disconnected.load(Ordering::SeqCst)
    }

    pub async fn disconnect(&self, client_id: u32) -> Result<()> {
        let Ok(client) = self.inner.client(client_id) else {
            return Ok(());
        };
        let r = client
            .handle
            .read()
            .await
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        client.shared.emit_disconnect(None);
        match r {
            Ok(()) | Err(russh::Error::SendError) => Ok(()),
            Err(e) => Err(Error::ssh(e)),
        }
    }

    /// Round trip of a `keepalive@openssh.com` request, in milliseconds. It opens no channel, so
    /// it works on any server, and it waits behind the connection's own traffic like typing does.
    pub async fn ping(&self, client_id: u32, timeout: Duration) -> Result<f64> {
        let c = self.inner.client(client_id)?;
        let handle = c.handle.read().await;
        let started = std::time::Instant::now();
        let reply = tokio::time::timeout(timeout, handle.send_ping()).await;
        let elapsed = started.elapsed();
        // russh's send_ping also returns Ok when the connection drops before the reply comes
        let closed = || handle.is_closed() || c.shared.disconnected.load(Ordering::SeqCst);
        match reply {
            Err(_) => Err(Error::new("timeout", "The server did not answer in time")),
            Ok(Err(russh::Error::SendError)) => Err(closed_error()),
            Ok(Err(e)) => Err(Error::ssh(e)),
            Ok(Ok(())) if closed() => Err(closed_error()),
            Ok(Ok(())) => Ok(elapsed.as_secs_f64() * 1000.0),
        }
    }

    // ---- authentication ---------------------------------------------------

    pub async fn auth_none(&self, client_id: u32, username: &str) -> Result<AuthResultInfo> {
        let c = self.inner.client(client_id)?;
        let mut h = c.handle.write().await;
        Ok(h.authenticate_none(username).await?.into())
    }

    pub async fn auth_password(
        &self,
        client_id: u32,
        username: &str,
        password: &str,
    ) -> Result<AuthResultInfo> {
        let c = self.inner.client(client_id)?;
        let mut h = c.handle.write().await;
        Ok(h.authenticate_password(username, password).await?.into())
    }

    pub async fn auth_publickey(
        &self,
        client_id: u32,
        username: &str,
        key_id: u32,
        hash_algorithm: Option<&str>,
    ) -> Result<AuthResultInfo> {
        let key = self
            .inner
            .keys
            .lock()
            .unwrap()
            .get(&key_id)
            .cloned()
            .ok_or_else(|| Error::not_found("key", key_id))?;
        let c = self.inner.client(client_id)?;
        let mut h = c.handle.write().await;
        let hash = match hash_algorithm {
            Some(name) => keys::hash_alg(Some(name))?,
            None if key.algorithm().is_rsa() => best_rsa_hash(&h).await,
            None => None,
        };
        Ok(h
            .authenticate_publickey(username, PrivateKeyWithHashAlg::new(key, hash))
            .await?
            .into())
    }

    /// `authenticateWithAgent` / `authenticateWithAgentIdentity` (`public_key` is
    /// the key blob in base64; only that identity is offered).
    pub async fn auth_agent(
        &self,
        client_id: u32,
        username: &str,
        spec: &AgentSpec,
        public_key: Option<&str>,
    ) -> Result<AuthResultInfo> {
        let wanted = public_key.map(keys::public_key_from_base64).transpose()?;
        let c = self.inner.client(client_id)?;
        let mut h = c.handle.write().await;
        let mut agent = AgentClient::connect(agent::connect(spec).await?);
        if let Some(binding) = h.agent_session_binding().cloned() {
            // Lets OpenSSH agents use destination-constrained keys; older agents
            // reject the extension, which is fine.
            let _ = agent.bind_session(&binding, false).await;
        }
        let mut identities = agent.request_identities().await.map_err(Error::keys)?;
        if let Some(wanted) = &wanted {
            identities.retain(|i| i.public_key().key_data() == wanted.key_data());
            if identities.is_empty() {
                return Err(Error::new(
                    "agent",
                    format!(
                        "The agent does not hold the key {}",
                        wanted.fingerprint(HashAlg::Sha256)
                    ),
                ));
            }
        }
        if identities.is_empty() {
            return Err(Error::new("agent", "The agent has no identities"));
        }
        let mut rsa_hash = None;
        let mut last: Result<AuthResultInfo> = Err(Error::new("agent", "No identity was accepted"));
        for identity in identities {
            let key = identity.public_key().into_owned();
            let hash = if key.algorithm().is_rsa() {
                if rsa_hash.is_none() {
                    rsa_hash = Some(best_rsa_hash(&h).await);
                }
                rsa_hash.flatten()
            } else {
                None
            };
            match h
                .authenticate_publickey_with(username, key, hash, &mut agent)
                .await
            {
                Ok(AuthResult::Success) => return Ok(AuthResult::Success.into()),
                Ok(failure) => last = Ok(failure.into()),
                Err(e) => last = Err(Error::new("agent", e.to_string())),
            }
            if h.is_closed() {
                break;
            }
        }
        last
    }

    pub async fn auth_keyboard_interactive_start(
        &self,
        client_id: u32,
        username: &str,
    ) -> Result<KbdiState> {
        let c = self.inner.client(client_id)?;
        let mut h = c.handle.write().await;
        Ok(h
            .authenticate_keyboard_interactive_start(username, None::<String>)
            .await?
            .into())
    }

    pub async fn auth_keyboard_interactive_respond(
        &self,
        client_id: u32,
        responses: Vec<String>,
    ) -> Result<KbdiState> {
        let c = self.inner.client(client_id)?;
        let mut h = c.handle.write().await;
        Ok(h
            .authenticate_keyboard_interactive_respond(responses)
            .await?
            .into())
    }

    // ---- channels ---------------------------------------------------------

    /// `openSessionChannel`: returns a pending channel id.
    pub async fn open_session_channel(&self, client_id: u32) -> Result<u32> {
        let c = self.inner.client(client_id)?;
        let ch = c.handle.read().await.channel_open_session().await?;
        Ok(self.inner.add_pending(client_id, ch))
    }

    /// `openTCPForwardChannel` (direct-tcpip): returns a pending channel id.
    pub async fn open_direct_tcpip(
        &self,
        client_id: u32,
        host: &str,
        port: u32,
        originator_address: &str,
        originator_port: u32,
    ) -> Result<u32> {
        let c = self.inner.client(client_id)?;
        let ch = c
            .handle
            .read()
            .await
            .channel_open_direct_tcpip(host, port, originator_address, originator_port)
            .await?;
        Ok(self.inner.add_pending(client_id, ch))
    }

    /// `forwardTCPPort` (remote forward); returns the bound port.
    pub async fn tcpip_forward(&self, client_id: u32, address: &str, port: u32) -> Result<u32> {
        let c = self.inner.client(client_id)?;
        let bound = c.handle.read().await.tcpip_forward(address, port).await?;
        Ok(if bound == 0 { port } else { bound })
    }

    pub async fn cancel_tcpip_forward(&self, client_id: u32, address: &str, port: u32) -> Result<()> {
        let c = self.inner.client(client_id)?;
        Ok(c.handle
            .read()
            .await
            .cancel_tcpip_forward(address, port)
            .await?)
    }

    /// `activateChannel`: the pending channel becomes a stream in the registry. Returns the
    /// stream id, which the `ssh_channel_*` requests and the `stream_*` commands take.
    pub fn channel_activate(&self, channel: u32, sink: Arc<dyn StreamSink>) -> Result<u32> {
        let pending = self.inner.take_pending(channel)?;
        let (id, _) = self
            .inner
            .streams
            .open(sink, crate::channel::stream_options(), move |output| {
                Ok(SshChannel::spawn(pending.channel, output))
            })?;
        Ok(id)
    }

    /// Close a pending channel without activating it.
    pub async fn channel_drop(&self, channel: u32) -> Result<()> {
        let p = self.inner.take_pending(channel)?;
        let _ = p.channel.close().await;
        Ok(())
    }

    /// Pipe a pending channel to a local target natively.
    pub async fn channel_bridge(&self, channel: u32, target: &BridgeTarget) -> Result<()> {
        let pending = self.inner.take_pending(channel)?;
        match forward::connect_target(target).await {
            Ok(io) => {
                tokio::spawn(forward::pipe(pending.channel.into_stream(), io));
                Ok(())
            }
            Err(e) => {
                let _ = pending.channel.close().await;
                Err(e)
            }
        }
    }

    pub fn channel(&self, id: u32) -> Result<Arc<SshChannel>> {
        self.inner.channel(id)
    }

    // ---- local forwards -----------------------------------------------------

    /// Listen on `bind_host:bind_port` and tunnel each connection (`-L` / `-D`).
    pub async fn forward_start(
        &self,
        client_id: u32,
        bind_host: &str,
        bind_port: u16,
        kind: ForwardKind,
    ) -> Result<ForwardStarted> {
        let client = self.inner.client(client_id)?;
        let listener = tokio::net::TcpListener::bind((bind_host, bind_port))
            .await
            .map_err(|e| Error::new("io", format!("Could not listen on {bind_host}:{bind_port}: {e}")))?;
        let port = listener.local_addr()?.port();
        let forward_id = self.inner.id();
        let cancel = CancellationToken::new();
        self.inner.forwards.lock().unwrap().insert(
            forward_id,
            ForwardEntry {
                client_id,
                cancel: cancel.clone(),
            },
        );
        let weak = Arc::downgrade(&client);
        tokio::spawn(async move {
            loop {
                let accepted = tokio::select! {
                    _ = cancel.cancelled() => break,
                    a = listener.accept() => a,
                };
                let Some(client) = weak.upgrade() else { break };
                match accepted {
                    Ok((socket, peer)) => {
                        tokio::spawn(forward_connection(
                            client,
                            forward_id,
                            socket,
                            peer,
                            kind.clone(),
                        ));
                    }
                    Err(e) => client.shared.emit(ClientEvent::ForwardError {
                        forward_id,
                        message: e.to_string(),
                    }),
                }
            }
        });
        Ok(ForwardStarted { forward_id, port })
    }

    pub fn forward_stop(&self, forward_id: u32) {
        if let Some(f) = self.inner.forwards.lock().unwrap().remove(&forward_id) {
            f.cancel.cancel();
        }
    }

    // ---- agent ----------------------------------------------------------------

    /// `SSHAgentStream.connect`: a raw stream to the local agent.
    pub async fn agent_connect(&self, spec: &AgentSpec, sink: Arc<dyn StreamSink>) -> Result<u32> {
        let io = agent::connect(spec).await?;
        let (reader, writer) = tokio::io::split(io);
        let options = IoOptions::new("agent").stream_options(crate::channel::stream_options());
        let (id, _) = self.inner.streams.spawn_io(reader, writer, sink, options)?;
        Ok(id)
    }

    // ---- SFTP -------------------------------------------------------------------

    /// `activateSFTP`: start SFTP on a pending session channel (see [`sftp::start`]).
    pub async fn sftp_start(
        &self,
        channel: u32,
        server_command: Option<&str>,
        events: EventSink<SftpEvent>,
    ) -> Result<u32> {
        let pending = self.inner.take_pending(channel)?;
        let id = self.inner.id();
        let weak = Arc::downgrade(&self.inner);
        let session = sftp::start(pending.channel, server_command, move || {
            events(SftpEvent::Closed);
            if let Some(m) = weak.upgrade() {
                m.sftp.lock().unwrap().remove(&id);
                m.files.lock().unwrap().retain(|_, f| f.sftp_id != id);
            }
        })
        .await?;
        self.inner.sftp.lock().unwrap().insert(
            id,
            SftpEntry {
                client_id: pending.client_id,
                session: Arc::new(session),
            },
        );
        Ok(id)
    }

    pub async fn sftp_close(&self, sftp_id: u32) -> Result<()> {
        let entry = self.inner.sftp.lock().unwrap().remove(&sftp_id);
        self.inner
            .files
            .lock()
            .unwrap()
            .retain(|_, f| f.sftp_id != sftp_id);
        if let Some(e) = entry {
            e.session.close().await?;
        }
        Ok(())
    }

    pub async fn sftp_read_dir(&self, sftp_id: u32, path: &str) -> Result<Vec<SftpDirEntry>> {
        sftp::read_dir(&*self.inner.sftp(sftp_id)?, path).await
    }

    pub async fn sftp_stat(&self, sftp_id: u32, path: &str) -> Result<SftpMetadata> {
        sftp::stat(&*self.inner.sftp(sftp_id)?, path).await
    }

    pub async fn sftp_lstat(&self, sftp_id: u32, path: &str) -> Result<SftpMetadata> {
        sftp::lstat(&*self.inner.sftp(sftp_id)?, path).await
    }

    pub async fn sftp_mkdir(&self, sftp_id: u32, path: &str) -> Result<()> {
        Ok(self.inner.sftp(sftp_id)?.create_dir(path).await?)
    }

    pub async fn sftp_rmdir(&self, sftp_id: u32, path: &str) -> Result<()> {
        Ok(self.inner.sftp(sftp_id)?.remove_dir(path).await?)
    }

    pub async fn sftp_unlink(&self, sftp_id: u32, path: &str) -> Result<()> {
        Ok(self.inner.sftp(sftp_id)?.remove_file(path).await?)
    }

    pub async fn sftp_rename(&self, sftp_id: u32, src: &str, dst: &str) -> Result<()> {
        Ok(self.inner.sftp(sftp_id)?.rename(src, dst).await?)
    }

    pub async fn sftp_chmod(&self, sftp_id: u32, path: &str, mode: u32) -> Result<()> {
        sftp::chmod(&*self.inner.sftp(sftp_id)?, path, mode).await
    }

    pub async fn sftp_readlink(&self, sftp_id: u32, path: &str) -> Result<String> {
        Ok(self.inner.sftp(sftp_id)?.read_link(path).await?)
    }

    pub async fn sftp_symlink(&self, sftp_id: u32, target: &str, link_path: &str) -> Result<()> {
        sftp::symlink(&*self.inner.sftp(sftp_id)?, target, link_path).await
    }

    pub async fn sftp_realpath(&self, sftp_id: u32, path: &str) -> Result<String> {
        Ok(self.inner.sftp(sftp_id)?.canonicalize(path).await?)
    }

    /// `permissions`: see [`sftp::open`].
    pub async fn sftp_open(
        &self,
        sftp_id: u32,
        path: &str,
        mode: u32,
        permissions: Option<u32>,
    ) -> Result<u32> {
        let file = sftp::open(&*self.inner.sftp(sftp_id)?, path, mode, permissions).await?;
        let id = self.inner.id();
        self.inner.files.lock().unwrap().insert(
            id,
            FileEntry {
                sftp_id,
                file: Arc::new(tokio::sync::Mutex::new(Some(file))),
            },
        );
        Ok(id)
    }

    /// `offset`: see [`sftp::read`].
    pub async fn sftp_file_read(
        &self,
        file_id: u32,
        len: usize,
        offset: Option<u64>,
    ) -> Result<Vec<u8>> {
        let slot = self.inner.file(file_id)?;
        let mut f = slot.lock().await;
        let f = f.as_mut().ok_or_else(|| Error::new("closed", "file is closed"))?;
        sftp::read(f, len.clamp(1, sftp::MAX_READ_LEN), offset).await
    }

    pub async fn sftp_file_write(&self, file_id: u32, data: &[u8]) -> Result<()> {
        let slot = self.inner.file(file_id)?;
        let mut f = slot.lock().await;
        let f = f.as_mut().ok_or_else(|| Error::new("closed", "file is closed"))?;
        sftp::write_all(f, data).await
    }

    pub async fn sftp_file_flush(&self, file_id: u32) -> Result<()> {
        use tokio::io::AsyncWriteExt;
        let slot = self.inner.file(file_id)?;
        let mut f = slot.lock().await;
        if let Some(f) = f.as_mut() {
            f.flush().await?;
        }
        Ok(())
    }

    /// `SFTPFile.shutdown()`: flush and close the remote handle.
    pub async fn sftp_file_close(&self, file_id: u32) -> Result<()> {
        use tokio::io::AsyncWriteExt;
        let Some(entry) = self.inner.files.lock().unwrap().remove(&file_id) else {
            return Ok(());
        };
        let file = entry.file.lock().await.take();
        if let Some(mut f) = file {
            f.flush().await?;
            f.close().await?;
        }
        Ok(())
    }
}

async fn best_rsa_hash(h: &client::Handle<ClientHandler>) -> Option<HashAlg> {
    match h.best_supported_rsa_hash().await {
        Ok(Some(hash)) => hash,
        // No server-sig-algs: every current server accepts rsa-sha2-256.
        _ => Some(HashAlg::Sha256),
    }
}

async fn forward_connection(
    client: Arc<Client>,
    forward_id: u32,
    mut socket: TcpStream,
    peer: std::net::SocketAddr,
    kind: ForwardKind,
) {
    let _ = socket.set_nodelay(true);
    let (host, port, socks) = match kind {
        ForwardKind::Local {
            target_host,
            target_port,
        } => (target_host, target_port, false),
        ForwardKind::Dynamic => match forward::socks5_accept(&mut socket).await {
            Ok((h, p)) => (h, p, true),
            Err(e) => {
                client.shared.emit(ClientEvent::ForwardError {
                    forward_id,
                    message: e.message,
                });
                return;
            }
        },
    };
    let opened = client
        .handle
        .read()
        .await
        .channel_open_direct_tcpip(
            host.clone(),
            port as u32,
            peer.ip().to_string(),
            peer.port() as u32,
        )
        .await;
    match opened {
        Ok(channel) => {
            if socks && forward::socks5_reply(&mut socket, 0).await.is_err() {
                return;
            }
            client.shared.emit(ClientEvent::ForwardConnection {
                forward_id,
                client_address: peer.ip().to_string(),
                client_port: peer.port(),
                target_address: host,
                target_port: port,
            });
            forward::pipe(channel.into_stream(), socket).await;
        }
        Err(e) => {
            if socks {
                let _ = forward::socks5_reply(&mut socket, 5).await;
            }
            client.shared.emit(ClientEvent::ForwardError {
                forward_id,
                message: format!("Remote rejected the connection to {host}:{port}: {e}"),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_event_serialization() {
        let v = serde_json::to_value(ClientEventEnvelope {
            client_id: 3,
            event: ClientEvent::TcpChannelOpen {
                channel: 9,
                target_address: "a".into(),
                target_port: 1,
                client_address: "b".into(),
                client_port: 2,
            },
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "clientId": 3,
                "event": "tcpChannelOpen",
                "data": {"channel": 9, "targetAddress": "a", "targetPort": 1, "clientAddress": "b", "clientPort": 2}
            })
        );
        let v = serde_json::to_value(SftpEvent::Closed).unwrap();
        assert_eq!(v, serde_json::json!({"event": "closed"}));
    }
}
