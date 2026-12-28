//! `ssh_*` / `sftp_*` app commands over [`SshManager`] (CONTRACTS 2.3); arguments are
//! camelCase on the JS side. Activated channels and agent connections are `tabby-stream`
//! streams: writing, half-closing (EOF), resizing and closing them use the generic `stream_*`
//! commands.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use tabby_stream::{ChannelSink, StreamEvent};
use tauri::State;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};

use crate::agent::{self, AgentSpec};
use crate::client::{
    AuthResultInfo, ClientEventEnvelope, ConnectConfig, EventSink, KbdiState, ParsedKey, SftpEvent, SshManager,
};
use crate::error::{Error, Result};
use crate::forward::{BridgeTarget, ForwardKind, ForwardStarted};
use crate::sftp::{SftpDirEntry, SftpMetadata};
use crate::transport::TransportSpec;

/// Header carrying the file id of a raw `sftp_file_write` body.
pub const SFTP_FILE_ID_HEADER: &str = "x-sftp-file-id";

fn event_sink<E: Serialize + Send + Sync + 'static>(ch: Channel<E>) -> EventSink<E> {
    Arc::new(move |event| {
        let _ = ch.send(event);
    })
}

/// A raw body with its id in `header`, or the JSON fallback `{ id, data: number[] }`.
fn id_and_bytes(request: &Request<'_>, header: &str) -> Result<(u32, Bytes)> {
    match request.body() {
        InvokeBody::Raw(bytes) => {
            let id = request
                .headers()
                .get(header)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| Error::invalid(format!("missing or invalid {header} header")))?;
            Ok((id, Bytes::copy_from_slice(bytes)))
        }
        InvokeBody::Json(value) => {
            #[derive(Deserialize)]
            struct Body {
                id: u32,
                data: Vec<u8>,
            }
            let body: Body = serde_json::from_value(value.clone())
                .map_err(|e| Error::invalid(format!("invalid write body: {e}")))?;
            Ok((body.id, Bytes::from(body.data)))
        }
    }
}

/// Result of `ssh_connect`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCreated {
    client_id: u32,
    peer_address: Option<String>,
}

/// A channel that is open but not yet activated, bridged or dropped.
#[derive(Serialize)]
pub struct ChannelCreated {
    channel: u32,
}

/// The id of a new stream, for the `stream_*` commands.
#[derive(Serialize)]
pub struct StreamCreated {
    id: u32,
}

/// Result of `sftp_start`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpCreated {
    sftp_id: u32,
}

/// Result of `sftp_open`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOpened {
    file_id: u32,
}

// ---- misc ------------------------------------------------------------------

/// Whether Pageant is running, so the frontend can offer it; `false` off Windows.
#[tauri::command]
pub fn ssh_is_pageant_running() -> bool {
    agent::is_pageant_running()
}

/// The keys an SSH agent holds, for picking one in a profile.
#[tauri::command]
pub async fn ssh_agent_identities(agent: AgentSpec) -> Result<Vec<agent::AgentIdentityInfo>> {
    agent::list_identities(&agent).await
}

/// Async so it runs off the main thread: decrypting a passphrase-protected OpenSSH key runs
/// bcrypt-pbkdf (~0.2 s for the default 16 rounds), which would freeze the window.
#[tauri::command]
pub async fn ssh_key_parse(
    state: State<'_, SshManager>,
    data: String,
    passphrase: Option<String>,
) -> Result<ParsedKey> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.key_parse(&data, passphrase.as_deref()))
        .await
        .map_err(|e| Error::new("keys", e.to_string()))?
}

/// Drops a key parsed by `ssh_key_parse`.
#[tauri::command]
pub fn ssh_key_free(state: State<'_, SshManager>, key_id: u32) {
    state.key_free(key_id)
}

// ---- connection & auth ------------------------------------------------------

/// Opens the transport and runs the SSH handshake. Host key, banner and disconnect events
/// arrive on `onEvent`; authentication is a separate step.
#[tauri::command]
pub async fn ssh_connect(
    state: State<'_, SshManager>,
    transport: TransportSpec,
    config: Option<ConnectConfig>,
    on_event: Channel<ClientEventEnvelope>,
) -> Result<ClientCreated> {
    let client_id = state
        .connect(transport, config.unwrap_or_default(), event_sink(on_event))
        .await?;
    let peer_address = state.peer_address(client_id).map(|ip| ip.to_string());
    Ok(ClientCreated {
        client_id,
        peer_address,
    })
}

/// Hold a client's events for the window it moves to (`ssh_client_attach`).
#[tauri::command]
pub fn ssh_client_hold(state: State<'_, SshManager>, client_id: u32) -> Result<()> {
    state.client_hold(client_id)
}

/// Point a client's events at this window, replaying held ones. `false` if it disconnected.
#[tauri::command]
pub fn ssh_client_attach(
    state: State<'_, SshManager>,
    client_id: u32,
    on_event: Channel<ClientEventEnvelope>,
) -> bool {
    state.client_attach(client_id, event_sink(on_event))
}

/// Answers a request from a connection event, such as accepting a host key.
#[tauri::command]
pub fn ssh_reply(
    state: State<'_, SshManager>,
    client_id: u32,
    request_id: u64,
    payload: serde_json::Value,
) -> Result<()> {
    let _ = client_id; // request ids are unique across clients
    state.reply(request_id, payload)
}

/// Ends a connection; one already gone is not an error.
#[tauri::command]
pub async fn ssh_disconnect(state: State<'_, SshManager>, client_id: u32) -> Result<()> {
    state.disconnect(client_id).await
}

/// Most a ping waits for its reply when the caller gives no limit.
pub const PING_TIMEOUT: Duration = Duration::from_secs(10);

/// Result of `ssh_ping`.
#[derive(Debug, Serialize)]
pub struct PingResult {
    pub ms: f64,
}

/// Round-trip time of the connection; `timeoutMs` defaults to [`PING_TIMEOUT`].
#[tauri::command]
pub async fn ssh_ping(
    state: State<'_, SshManager>,
    client_id: u32,
    timeout_ms: Option<u64>,
) -> Result<PingResult> {
    let timeout = timeout_ms.filter(|&t| t > 0).map_or(PING_TIMEOUT, Duration::from_millis);
    Ok(PingResult { ms: state.ping(client_id, timeout).await? })
}

/// Tries the `none` method, which also tells what the server offers.
#[tauri::command]
pub async fn ssh_auth_none(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
) -> Result<AuthResultInfo> {
    state.auth_none(client_id, &username).await
}

/// Password authentication.
#[tauri::command]
pub async fn ssh_auth_password(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
    password: String,
) -> Result<AuthResultInfo> {
    state.auth_password(client_id, &username, &password).await
}

/// Authenticates with a key from `ssh_key_parse`.
#[tauri::command]
pub async fn ssh_auth_publickey(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
    key_id: u32,
    hash_algorithm: Option<String>,
) -> Result<AuthResultInfo> {
    state
        .auth_publickey(client_id, &username, key_id, hash_algorithm.as_deref())
        .await
}

/// Authenticates through an SSH agent, optionally with only the given public key.
#[tauri::command]
pub async fn ssh_auth_agent(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
    agent: AgentSpec,
    public_key: Option<String>,
) -> Result<AuthResultInfo> {
    state
        .auth_agent(client_id, &username, &agent, public_key.as_deref())
        .await
}

/// Begins keyboard-interactive authentication; the result may carry prompts.
#[tauri::command]
pub async fn ssh_auth_keyboard_interactive_start(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
) -> Result<KbdiState> {
    state
        .auth_keyboard_interactive_start(client_id, &username)
        .await
}

/// Sends the answers to the last keyboard-interactive prompts.
#[tauri::command]
pub async fn ssh_auth_keyboard_interactive_respond(
    state: State<'_, SshManager>,
    client_id: u32,
    responses: Vec<String>,
) -> Result<KbdiState> {
    state
        .auth_keyboard_interactive_respond(client_id, responses)
        .await
}

// ---- channels ------------------------------------------------------------------

/// Opens a session channel, left pending until activated or used for SFTP.
#[tauri::command]
pub async fn ssh_open_session_channel(
    state: State<'_, SshManager>,
    client_id: u32,
) -> Result<ChannelCreated> {
    let channel = state.open_session_channel(client_id).await?;
    Ok(ChannelCreated { channel })
}

/// Opens a `direct-tcpip` channel to a host reached from the server.
#[tauri::command]
pub async fn ssh_open_direct_tcpip(
    state: State<'_, SshManager>,
    client_id: u32,
    address_to_connect_to: String,
    port_to_connect_to: u32,
    originator_address: String,
    originator_port: u32,
) -> Result<ChannelCreated> {
    let channel = state
        .open_direct_tcpip(
            client_id,
            &address_to_connect_to,
            port_to_connect_to,
            &originator_address,
            originator_port,
        )
        .await?;
    Ok(ChannelCreated { channel })
}

/// Asks the server to listen (`-R`); returns the bound port.
#[tauri::command]
pub async fn ssh_tcpip_forward(
    state: State<'_, SshManager>,
    client_id: u32,
    address: String,
    port: u32,
) -> Result<u32> {
    state.tcpip_forward(client_id, &address, port).await
}

/// Stops a remote forward.
#[tauri::command]
pub async fn ssh_cancel_tcpip_forward(
    state: State<'_, SshManager>,
    client_id: u32,
    address: String,
    port: u32,
) -> Result<()> {
    state.cancel_tcpip_forward(client_id, &address, port).await
}

/// Turns a pending channel into a stream.
#[tauri::command]
pub async fn ssh_channel_activate(
    state: State<'_, SshManager>,
    channel: u32,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
) -> Result<StreamCreated> {
    let id = state.channel_activate(channel, ChannelSink::new(on_data, on_event).boxed())?;
    Ok(StreamCreated { id })
}

/// Closes a pending channel without using it.
#[tauri::command]
pub async fn ssh_channel_drop(state: State<'_, SshManager>, channel: u32) -> Result<()> {
    state.channel_drop(channel).await
}

/// Pipes a pending channel to a local port, socket or agent without the data entering the page.
#[tauri::command]
pub async fn ssh_channel_bridge(
    state: State<'_, SshManager>,
    channel: u32,
    target: BridgeTarget,
) -> Result<()> {
    state.channel_bridge(channel, &target).await
}

/// Requests a PTY on channel stream `id`; pixel sizes default to 0.
#[tauri::command]
pub async fn ssh_channel_request_pty(
    state: State<'_, SshManager>,
    id: u32,
    term: String,
    cols: u32,
    rows: u32,
    pix_width: Option<u32>,
    pix_height: Option<u32>,
) -> Result<()> {
    state
        .channel(id)?
        .request_pty(
            &term,
            cols,
            rows,
            pix_width.unwrap_or(0),
            pix_height.unwrap_or(0),
        )
        .await
}

/// Starts the login shell on channel stream `id`.
#[tauri::command]
pub async fn ssh_channel_request_shell(state: State<'_, SshManager>, id: u32) -> Result<()> {
    state.channel(id)?.request_shell().await
}

/// Runs a command on channel stream `id`.
#[tauri::command]
pub async fn ssh_channel_request_exec(
    state: State<'_, SshManager>,
    id: u32,
    command: String,
) -> Result<()> {
    state.channel(id)?.request_exec(&command).await
}

/// Starts a subsystem on channel stream `id`.
#[tauri::command]
pub async fn ssh_channel_request_subsystem(
    state: State<'_, SshManager>,
    id: u32,
    name: String,
) -> Result<()> {
    state.channel(id)?.request_subsystem(&name).await
}

/// Sets a remote environment variable; `false` if the server refused it.
#[tauri::command]
pub async fn ssh_channel_request_env(
    state: State<'_, SshManager>,
    id: u32,
    name: String,
    value: String,
) -> Result<bool> {
    state.channel(id)?.request_env(&name, &value).await
}

/// Asks for X11 forwarding on channel stream `id`.
#[tauri::command]
pub async fn ssh_channel_request_x11(
    state: State<'_, SshManager>,
    id: u32,
    single_connection: bool,
    auth_protocol: String,
    auth_cookie: String,
    screen_number: u32,
) -> Result<()> {
    state
        .channel(id)?
        .request_x11(single_connection, &auth_protocol, &auth_cookie, screen_number)
        .await
}

/// Asks for agent forwarding on channel stream `id`.
#[tauri::command]
pub async fn ssh_channel_request_agent_forwarding(
    state: State<'_, SshManager>,
    id: u32,
) -> Result<()> {
    state.channel(id)?.request_agent_forwarding().await
}

/// Reports the terminal's new size to the server.
#[tauri::command]
pub async fn ssh_channel_window_change(
    state: State<'_, SshManager>,
    id: u32,
    cols: u32,
    rows: u32,
    pix_width: Option<u32>,
    pix_height: Option<u32>,
) -> Result<()> {
    state
        .channel(id)?
        .window_change(cols, rows, pix_width.unwrap_or(0), pix_height.unwrap_or(0))
        .await
}

/// Sends a signal to the remote process.
#[tauri::command]
pub async fn ssh_channel_signal(
    state: State<'_, SshManager>,
    id: u32,
    signal: String,
) -> Result<()> {
    state.channel(id)?.signal(&signal).await
}

// ---- forwards & agent ------------------------------------------------------------

/// Starts a local (`-L`) or dynamic (`-D`) forward listener.
#[tauri::command]
pub async fn ssh_forward_start(
    state: State<'_, SshManager>,
    client_id: u32,
    bind_host: String,
    bind_port: u16,
    forward: ForwardKind,
) -> Result<ForwardStarted> {
    state
        .forward_start(client_id, &bind_host, bind_port, forward)
        .await
}

/// Stops a local or dynamic forward listener.
#[tauri::command]
pub fn ssh_forward_stop(state: State<'_, SshManager>, forward_id: u32) {
    state.forward_stop(forward_id)
}

/// Opens a raw stream to the local SSH agent.
#[tauri::command]
pub async fn ssh_agent_connect(
    state: State<'_, SshManager>,
    agent: AgentSpec,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
) -> Result<StreamCreated> {
    let id = state
        .agent_connect(&agent, ChannelSink::new(on_data, on_event).boxed())
        .await?;
    Ok(StreamCreated { id })
}

// ---- SFTP ---------------------------------------------------------------------------

/// Starts SFTP on a pending session channel; `onEvent` reports when it closes.
#[tauri::command]
pub async fn sftp_start(
    state: State<'_, SshManager>,
    channel: u32,
    server_command: Option<String>,
    on_event: Channel<SftpEvent>,
) -> Result<SftpCreated> {
    let sftp_id = state
        .sftp_start(channel, server_command.as_deref(), event_sink(on_event))
        .await?;
    Ok(SftpCreated { sftp_id })
}

/// Closes an SFTP session and its files.
#[tauri::command]
pub async fn sftp_close(state: State<'_, SshManager>, sftp_id: u32) -> Result<()> {
    state.sftp_close(sftp_id).await
}

/// Lists a remote directory.
#[tauri::command]
pub async fn sftp_read_dir(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<Vec<SftpDirEntry>> {
    state.sftp_read_dir(sftp_id, &path).await
}

/// Remote metadata, following symlinks.
#[tauri::command]
pub async fn sftp_stat(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<SftpMetadata> {
    state.sftp_stat(sftp_id, &path).await
}

/// Remote metadata of a symlink itself.
#[tauri::command]
pub async fn sftp_lstat(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<SftpMetadata> {
    state.sftp_lstat(sftp_id, &path).await
}

/// Creates a remote directory.
#[tauri::command]
pub async fn sftp_mkdir(state: State<'_, SshManager>, sftp_id: u32, path: String) -> Result<()> {
    state.sftp_mkdir(sftp_id, &path).await
}

/// Removes an empty remote directory.
#[tauri::command]
pub async fn sftp_rmdir(state: State<'_, SshManager>, sftp_id: u32, path: String) -> Result<()> {
    state.sftp_rmdir(sftp_id, &path).await
}

/// Removes a remote file or symlink.
#[tauri::command]
pub async fn sftp_unlink(state: State<'_, SshManager>, sftp_id: u32, path: String) -> Result<()> {
    state.sftp_unlink(sftp_id, &path).await
}

/// Renames or moves a remote path.
#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, SshManager>,
    sftp_id: u32,
    src: String,
    dst: String,
) -> Result<()> {
    state.sftp_rename(sftp_id, &src, &dst).await
}

/// Sets remote permission bits.
#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
    mode: u32,
) -> Result<()> {
    state.sftp_chmod(sftp_id, &path, mode).await
}

/// The target of a remote symlink.
#[tauri::command]
pub async fn sftp_readlink(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<String> {
    state.sftp_readlink(sftp_id, &path).await
}

/// Creates a symlink at `linkPath` pointing to `target`.
#[tauri::command]
pub async fn sftp_symlink(
    state: State<'_, SshManager>,
    sftp_id: u32,
    target: String,
    link_path: String,
) -> Result<()> {
    state.sftp_symlink(sftp_id, &target, &link_path).await
}

/// The server's canonical form of a path.
#[tauri::command]
pub async fn sftp_realpath(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<String> {
    state.sftp_realpath(sftp_id, &path).await
}

/// Opens a remote file; `mode` holds `SSH_FXF_*` flags and `permissions` applies to a created file.
#[tauri::command]
pub async fn sftp_open(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
    mode: u32,
    permissions: Option<u32>,
) -> Result<FileOpened> {
    let file_id = state.sftp_open(sftp_id, &path, mode, permissions).await?;
    Ok(FileOpened { file_id })
}

/// Returns raw bytes (an `ArrayBuffer` in JS); empty at end of file.
#[tauri::command]
pub async fn sftp_file_read(
    state: State<'_, SshManager>,
    file_id: u32,
    length: usize,
    offset: Option<u64>,
) -> Result<Response> {
    Ok(Response::new(state.sftp_file_read(file_id, length, offset).await?))
}

/// Raw body with the id in the `x-sftp-file-id` header, or JSON `{ id, data }`.
#[tauri::command]
pub async fn sftp_file_write(state: State<'_, SshManager>, request: Request<'_>) -> Result<()> {
    let (id, data) = id_and_bytes(&request, SFTP_FILE_ID_HEADER)?;
    state.sftp_file_write(id, &data).await
}

/// Flushes writes to a remote file.
#[tauri::command]
pub async fn sftp_file_flush(state: State<'_, SshManager>, file_id: u32) -> Result<()> {
    state.sftp_file_flush(file_id).await
}

/// Flushes and closes a remote file; an unknown id is not an error.
#[tauri::command]
pub async fn sftp_file_close(state: State<'_, SshManager>, file_id: u32) -> Result<()> {
    state.sftp_file_close(file_id).await
}
