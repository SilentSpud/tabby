//! Tauri commands, `plugin:tabby-net|tcp_*`.

use std::time::Duration;

use serde::Serialize;
use tabby_io_stream::{ChannelSink, StreamEvent, StreamId};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, State};

use crate::{
    ConnectTarget, Connected, ListenProtocol, ListenerEvent, ListenerId, ListenerSink, Listening, Net, NetError,
    PendingId,
};

struct ListenerChannel(Channel<ListenerEvent>);

impl ListenerSink for ListenerChannel {
    fn event(&self, event: ListenerEvent) -> bool {
        self.0.send(event).is_ok()
    }
}

#[derive(Serialize)]
struct Accepted {
    id: StreamId,
}

/// `{host, port}` for TCP or `{path}` for a Unix-domain socket.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn tcp_connect(
    host: Option<String>,
    port: Option<u16>,
    path: Option<String>,
    timeout_ms: Option<u64>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    net: State<'_, Net>,
) -> Result<Connected, NetError> {
    let target = match (path, host, port) {
        (Some(path), _, _) => ConnectTarget::Unix { path },
        (None, Some(host), Some(port)) => ConnectTarget::Tcp { host, port },
        _ => return Err(NetError::InvalidArgs("either path or host and port are required".into())),
    };
    net.connect(target, timeout_ms.map(Duration::from_millis), ChannelSink::new(on_data, on_event)).await
}

#[tauri::command]
async fn tcp_listen(
    host: Option<String>,
    port: u16,
    protocol: Option<ListenProtocol>,
    on_connection: Channel<ListenerEvent>,
    net: State<'_, Net>,
) -> Result<Listening, NetError> {
    let sink = std::sync::Arc::new(ListenerChannel(on_connection));
    net.listen(host.as_deref().unwrap_or(""), port, protocol.unwrap_or_default(), sink).await
}

#[tauri::command]
fn tcp_unlisten(listener_id: ListenerId, net: State<'_, Net>) -> Result<(), NetError> {
    net.unlisten(listener_id)
}

#[tauri::command]
async fn tcp_accept(
    pending_id: PendingId,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    net: State<'_, Net>,
) -> Result<Accepted, NetError> {
    let id = net.accept(pending_id, ChannelSink::new(on_data, on_event)).await?;
    Ok(Accepted { id })
}

#[tauri::command]
async fn tcp_reject(pending_id: PendingId, net: State<'_, Net>) -> Result<(), NetError> {
    net.reject(pending_id).await
}

/// `.plugin(tabby_net::init())`. Also add `tabby_io_stream::init()` for `stream_*`.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tabby-net")
        .invoke_handler(tauri::generate_handler![tcp_connect, tcp_listen, tcp_unlisten, tcp_accept, tcp_reject])
        .setup(|app, _| {
            app.manage(Net::new(tabby_io_stream::registry(app)));
            Ok(())
        })
        .build()
}
