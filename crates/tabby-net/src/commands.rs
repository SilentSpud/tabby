//! `tcp_*` app commands (CONTRACTS 2.2). Writing, acking, half-closing and closing connections
//! use the generic `stream_*` commands from tabby-stream.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tabby_stream::{ChannelSink, StreamEvent};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Runtime, State};

use crate::{
    ConnectTarget, Connected, ListenProtocol, ListenerEvent, ListenerId, ListenerSink, Listening, Net, NetError,
    PendingId, StreamId,
};

/// This crate's commands. The app also manages a [`Net`] built on its `StreamRegistry`.
pub fn command_set<R: Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(crate::commands; tcp_connect, tcp_listen, tcp_unlisten, tcp_accept, tcp_reject)
}

struct ListenerChannel(Channel<ListenerEvent>);

impl ListenerSink for ListenerChannel {
    fn event(&self, event: ListenerEvent) -> bool {
        self.0.send(event).is_ok()
    }
}

#[derive(Serialize)]
pub struct Accepted {
    id: StreamId,
}

/// `{host, port}` for TCP or `{path}` for a Unix-domain socket or Windows named pipe.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn tcp_connect(
    host: Option<String>,
    port: Option<u16>,
    path: Option<String>,
    timeout_ms: Option<u64>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    net: State<'_, Net>,
) -> Result<Connected, NetError> {
    let target = match (path, host, port) {
        (Some(path), _, _) => ConnectTarget::Local { path },
        (None, Some(host), Some(port)) => ConnectTarget::Tcp { host, port },
        _ => return Err(NetError::InvalidArgs("either path or host and port are required".into())),
    };
    let sink = ChannelSink::new(on_data, on_event).boxed();
    net.connect(target, timeout_ms.map(Duration::from_millis), sink).await
}

#[tauri::command]
pub async fn tcp_listen(
    host: Option<String>,
    port: u16,
    protocol: Option<ListenProtocol>,
    on_connection: Channel<ListenerEvent>,
    net: State<'_, Net>,
) -> Result<Listening, NetError> {
    let sink = Arc::new(ListenerChannel(on_connection));
    net.listen(host.as_deref().unwrap_or(""), port, protocol.unwrap_or_default(), sink).await
}

#[tauri::command]
pub fn tcp_unlisten(listener_id: ListenerId, net: State<'_, Net>) -> Result<(), NetError> {
    net.unlisten(listener_id)
}

#[tauri::command]
pub async fn tcp_accept(
    pending_id: PendingId,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    net: State<'_, Net>,
) -> Result<Accepted, NetError> {
    let id = net.accept(pending_id, ChannelSink::new(on_data, on_event).boxed()).await?;
    Ok(Accepted { id })
}

#[tauri::command]
pub async fn tcp_reject(pending_id: PendingId, net: State<'_, Net>) -> Result<(), NetError> {
    net.reject(pending_id).await
}
