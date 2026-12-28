//! `ws_connect`. Writing, acking and closing use the generic `stream_*` commands.

use std::time::Duration;

use tabby_stream::{ChannelSink, StreamEvent, StreamRegistry};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::{ConnectOptions, Connected, WsError};

/// Opens a WebSocket for a tabby-websocket tab and returns its stream id. Data is framed as
/// the crate docs describe; a `ping_interval_ms` of 0 sends no pings, and the default timeout is 30 s.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ws_connect(
    url: String,
    protocols: Option<Vec<String>>,
    headers: Option<Vec<(String, String)>>,
    accept_invalid_certs: Option<bool>,
    timeout_ms: Option<u64>,
    ping_interval_ms: Option<u64>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    registry: State<'_, StreamRegistry>,
) -> Result<Connected, WsError> {
    let options = ConnectOptions {
        url,
        protocols: protocols.unwrap_or_default(),
        headers: headers.unwrap_or_default(),
        accept_invalid_certs: accept_invalid_certs.unwrap_or(false),
        timeout: timeout_ms.map(Duration::from_millis),
        ping_interval: ping_interval_ms
            .filter(|ms| *ms > 0)
            .map(Duration::from_millis),
    };
    crate::connect(
        &registry,
        options,
        ChannelSink::new(on_data, on_event).boxed(),
    )
    .await
}
