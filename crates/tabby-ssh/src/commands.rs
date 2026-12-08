//! Tauri commands over [`SshManager`]. Invoked from JS as
//! `plugin:tabby-ssh|<name>`; arguments are camelCase on the JS side.

use std::sync::Arc;

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};

use crate::agent::{self, AgentSpec};
use crate::algorithms::{self, SupportedAlgorithms};
use crate::client::{
    AuthResultInfo, ClientEventEnvelope, ConnectConfig, KbdiState, ParsedKey, SftpEvent, SshManager,
};
use crate::error::{Error, Result};
use crate::forward::{BridgeTarget, ForwardKind, ForwardStarted};
use crate::keys::{self, PublicKeyInfo};
use crate::sftp::{SftpDirEntry, SftpMetadata};
use crate::stream::{DataSink, EventSink, StreamEventEnvelope};
use crate::transport::TransportSpec;

/// Header carrying the stream id of a raw `ssh_stream_write` body (CONTRACTS 2.1).
pub const STREAM_ID_HEADER: &str = "x-stream-id";
/// Header carrying the file id of a raw `sftp_file_write` body.
pub const SFTP_FILE_ID_HEADER: &str = "x-sftp-file-id";

fn data_sink(ch: Channel<InvokeResponseBody>) -> DataSink {
    Arc::new(move |bytes| {
        let _ = ch.send(InvokeResponseBody::Raw(bytes));
    })
}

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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCreated {
    client_id: u32,
}

#[derive(Serialize)]
pub struct ChannelCreated {
    channel: u32,
}

#[derive(Serialize)]
pub struct StreamCreated {
    id: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpCreated {
    sftp_id: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOpened {
    file_id: u32,
}

// ---- misc ------------------------------------------------------------------

#[tauri::command]
pub fn ssh_supported_algorithms() -> SupportedAlgorithms {
    algorithms::supported()
}

#[tauri::command]
pub fn ssh_is_pageant_running() -> bool {
    agent::is_pageant_running()
}

#[tauri::command]
pub fn ssh_key_parse(
    state: State<'_, SshManager>,
    data: String,
    passphrase: Option<String>,
) -> Result<ParsedKey> {
    state.key_parse(&data, passphrase.as_deref())
}

#[tauri::command]
pub fn ssh_key_free(state: State<'_, SshManager>, key_id: u32) {
    state.key_free(key_id)
}

#[tauri::command]
pub fn ssh_public_key_parse(data: String) -> Result<PublicKeyInfo> {
    Ok(PublicKeyInfo::new(&keys::parse_public_key(&data)?))
}

// ---- connection & auth ------------------------------------------------------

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
    Ok(ClientCreated { client_id })
}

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

#[tauri::command]
pub async fn ssh_disconnect(state: State<'_, SshManager>, client_id: u32) -> Result<()> {
    state.disconnect(client_id).await
}

#[tauri::command]
pub async fn ssh_auth_none(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
) -> Result<AuthResultInfo> {
    state.auth_none(client_id, &username).await
}

#[tauri::command]
pub async fn ssh_auth_password(
    state: State<'_, SshManager>,
    client_id: u32,
    username: String,
    password: String,
) -> Result<AuthResultInfo> {
    state.auth_password(client_id, &username, &password).await
}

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

#[tauri::command]
pub async fn ssh_open_session_channel(
    state: State<'_, SshManager>,
    client_id: u32,
) -> Result<ChannelCreated> {
    let channel = state.open_session_channel(client_id).await?;
    Ok(ChannelCreated { channel })
}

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

#[tauri::command]
pub async fn ssh_tcpip_forward(
    state: State<'_, SshManager>,
    client_id: u32,
    address: String,
    port: u32,
) -> Result<u32> {
    state.tcpip_forward(client_id, &address, port).await
}

#[tauri::command]
pub async fn ssh_cancel_tcpip_forward(
    state: State<'_, SshManager>,
    client_id: u32,
    address: String,
    port: u32,
) -> Result<()> {
    state.cancel_tcpip_forward(client_id, &address, port).await
}

#[tauri::command]
pub fn ssh_channel_activate(
    state: State<'_, SshManager>,
    channel: u32,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEventEnvelope>,
) -> Result<StreamCreated> {
    let id = state.channel_activate(channel, data_sink(on_data), event_sink(on_event))?;
    Ok(StreamCreated { id })
}

#[tauri::command]
pub async fn ssh_channel_drop(state: State<'_, SshManager>, channel: u32) -> Result<()> {
    state.channel_drop(channel).await
}

#[tauri::command]
pub async fn ssh_channel_bridge(
    state: State<'_, SshManager>,
    channel: u32,
    target: BridgeTarget,
) -> Result<()> {
    state.channel_bridge(channel, &target).await
}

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

#[tauri::command]
pub async fn ssh_channel_request_shell(state: State<'_, SshManager>, id: u32) -> Result<()> {
    state.channel(id)?.request_shell().await
}

#[tauri::command]
pub async fn ssh_channel_request_exec(
    state: State<'_, SshManager>,
    id: u32,
    command: String,
) -> Result<()> {
    state.channel(id)?.request_exec(&command).await
}

#[tauri::command]
pub async fn ssh_channel_request_subsystem(
    state: State<'_, SshManager>,
    id: u32,
    name: String,
) -> Result<()> {
    state.channel(id)?.request_subsystem(&name).await
}

#[tauri::command]
pub async fn ssh_channel_request_env(
    state: State<'_, SshManager>,
    id: u32,
    name: String,
    value: String,
) -> Result<bool> {
    state.channel(id)?.request_env(&name, &value).await
}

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

#[tauri::command]
pub async fn ssh_channel_request_agent_forwarding(
    state: State<'_, SshManager>,
    id: u32,
) -> Result<()> {
    state.channel(id)?.request_agent_forwarding().await
}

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

#[tauri::command]
pub async fn ssh_channel_signal(
    state: State<'_, SshManager>,
    id: u32,
    signal: String,
) -> Result<()> {
    state.channel(id)?.signal(&signal).await
}

// ---- streams (CONTRACTS 2.1, `stream_*` once tabby-stream lands) ---------------

/// Raw body (`Uint8Array`) with the id in the `x-stream-id` header, or JSON `{ id, data }`.
#[tauri::command]
pub async fn ssh_stream_write(state: State<'_, SshManager>, request: Request<'_>) -> Result<()> {
    let (id, data) = id_and_bytes(&request, STREAM_ID_HEADER)?;
    state.stream_write(id, data).await
}

#[tauri::command]
pub fn ssh_stream_ack(state: State<'_, SshManager>, id: u32, bytes: usize) -> Result<()> {
    state.stream_ack(id, bytes)
}

#[tauri::command]
pub async fn ssh_stream_eof(state: State<'_, SshManager>, id: u32) -> Result<()> {
    state.stream_eof(id).await
}

#[tauri::command]
pub async fn ssh_stream_resize(
    state: State<'_, SshManager>,
    id: u32,
    cols: u32,
    rows: u32,
) -> Result<()> {
    state.stream_resize(id, cols, rows).await
}

#[tauri::command]
pub async fn ssh_stream_close(state: State<'_, SshManager>, id: u32) -> Result<()> {
    state.stream_close(id).await
}

// ---- forwards & agent ------------------------------------------------------------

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

#[tauri::command]
pub fn ssh_forward_stop(state: State<'_, SshManager>, forward_id: u32) {
    state.forward_stop(forward_id)
}

#[tauri::command]
pub async fn ssh_agent_connect(
    state: State<'_, SshManager>,
    agent: AgentSpec,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEventEnvelope>,
) -> Result<StreamCreated> {
    let id = state
        .agent_connect(&agent, data_sink(on_data), event_sink(on_event))
        .await?;
    Ok(StreamCreated { id })
}

// ---- SFTP ---------------------------------------------------------------------------

#[tauri::command]
pub async fn sftp_start(
    state: State<'_, SshManager>,
    channel: u32,
    on_event: Channel<SftpEvent>,
) -> Result<SftpCreated> {
    let sftp_id = state.sftp_start(channel, event_sink(on_event)).await?;
    Ok(SftpCreated { sftp_id })
}

#[tauri::command]
pub async fn sftp_close(state: State<'_, SshManager>, sftp_id: u32) -> Result<()> {
    state.sftp_close(sftp_id).await
}

#[tauri::command]
pub async fn sftp_read_dir(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<Vec<SftpDirEntry>> {
    state.sftp_read_dir(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_stat(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<SftpMetadata> {
    state.sftp_stat(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_lstat(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<SftpMetadata> {
    state.sftp_lstat(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_mkdir(state: State<'_, SshManager>, sftp_id: u32, path: String) -> Result<()> {
    state.sftp_mkdir(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_rmdir(state: State<'_, SshManager>, sftp_id: u32, path: String) -> Result<()> {
    state.sftp_rmdir(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_unlink(state: State<'_, SshManager>, sftp_id: u32, path: String) -> Result<()> {
    state.sftp_unlink(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, SshManager>,
    sftp_id: u32,
    src: String,
    dst: String,
) -> Result<()> {
    state.sftp_rename(sftp_id, &src, &dst).await
}

#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
    mode: u32,
) -> Result<()> {
    state.sftp_chmod(sftp_id, &path, mode).await
}

#[tauri::command]
pub async fn sftp_readlink(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<String> {
    state.sftp_readlink(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_symlink(
    state: State<'_, SshManager>,
    sftp_id: u32,
    target: String,
    link_path: String,
) -> Result<()> {
    state.sftp_symlink(sftp_id, &target, &link_path).await
}

#[tauri::command]
pub async fn sftp_realpath(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
) -> Result<String> {
    state.sftp_realpath(sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_open(
    state: State<'_, SshManager>,
    sftp_id: u32,
    path: String,
    mode: u32,
) -> Result<FileOpened> {
    let file_id = state.sftp_open(sftp_id, &path, mode).await?;
    Ok(FileOpened { file_id })
}

/// Returns raw bytes (an `ArrayBuffer` in JS); empty at end of file.
#[tauri::command]
pub async fn sftp_file_read(
    state: State<'_, SshManager>,
    file_id: u32,
    length: usize,
) -> Result<Response> {
    Ok(Response::new(state.sftp_file_read(file_id, length).await?))
}

/// Raw body with the id in the `x-sftp-file-id` header, or JSON `{ id, data }`.
#[tauri::command]
pub async fn sftp_file_write(state: State<'_, SshManager>, request: Request<'_>) -> Result<()> {
    let (id, data) = id_and_bytes(&request, SFTP_FILE_ID_HEADER)?;
    state.sftp_file_write(id, &data).await
}

#[tauri::command]
pub async fn sftp_file_flush(state: State<'_, SshManager>, file_id: u32) -> Result<()> {
    state.sftp_file_flush(file_id).await
}

#[tauri::command]
pub async fn sftp_file_close(state: State<'_, SshManager>, file_id: u32) -> Result<()> {
    state.sftp_file_close(file_id).await
}
