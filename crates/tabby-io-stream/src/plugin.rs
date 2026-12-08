//! Tauri glue: the `tabby-io-stream` plugin and a `Channel`-backed sink.

use std::sync::Arc;

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, State};

use crate::{StreamError, StreamEvent, StreamId, StreamRegistry, StreamSink};

/// Sends output as raw bytes (`ArrayBuffer` in JS) and events as JSON.
pub struct ChannelSink {
    pub data: Channel<InvokeResponseBody>,
    pub events: Channel<StreamEvent>,
}

impl ChannelSink {
    pub fn new(data: Channel<InvokeResponseBody>, events: Channel<StreamEvent>) -> Arc<Self> {
        Arc::new(Self { data, events })
    }
}

impl StreamSink for ChannelSink {
    fn data(&self, bytes: Vec<u8>) -> bool {
        self.data.send(InvokeResponseBody::Raw(bytes)).is_ok()
    }

    fn event(&self, event: StreamEvent) -> bool {
        self.events.send(event).is_ok()
    }
}

/// The app-wide registry, created on first use so that plugin order does not matter.
pub fn registry<R: Runtime, M: Manager<R>>(manager: &M) -> StreamRegistry {
    if let Some(state) = manager.try_state::<StreamRegistry>() {
        return state.inner().clone();
    }
    manager.manage(StreamRegistry::default());
    manager.state::<StreamRegistry>().inner().clone()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsonWrite {
    id: StreamId,
    data: Vec<u8>,
}

/// `stream_write`: raw body with the id in the `x-stream-id` header, or JSON `{ id, data: number[] }`.
#[tauri::command]
async fn stream_write(request: Request<'_>, registry: State<'_, StreamRegistry>) -> Result<(), StreamError> {
    let (id, data) = match request.body() {
        InvokeBody::Raw(bytes) => {
            let id = request
                .headers()
                .get("x-stream-id")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<StreamId>().ok())
                .ok_or_else(|| StreamError::InvalidArgs("missing or invalid x-stream-id header".into()))?;
            (id, bytes.clone())
        }
        InvokeBody::Json(value) => {
            let parsed: JsonWrite = serde_json::from_value(value.clone())
                .map_err(|e| StreamError::InvalidArgs(e.to_string()))?;
            (parsed.id, parsed.data)
        }
    };
    registry.write(id, data).await
}

#[tauri::command]
fn stream_ack(id: StreamId, bytes: usize, registry: State<'_, StreamRegistry>) -> Result<(), StreamError> {
    registry.ack(id, bytes)
}

#[tauri::command]
async fn stream_end(id: StreamId, registry: State<'_, StreamRegistry>) -> Result<(), StreamError> {
    registry.end(id).await
}

#[tauri::command]
fn stream_close(id: StreamId, registry: State<'_, StreamRegistry>) -> Result<(), StreamError> {
    registry.close(id)
}

#[tauri::command]
fn stream_kill(id: StreamId, signal: Option<String>, registry: State<'_, StreamRegistry>) -> Result<(), StreamError> {
    let _ = signal;
    registry.close(id)
}

#[tauri::command]
fn stream_resize(id: StreamId, cols: u16, rows: u16, registry: State<'_, StreamRegistry>) -> Result<(), StreamError> {
    registry.resize(id, cols, rows)
}

/// `.plugin(tabby_io_stream::init())`. Commands are `plugin:tabby-io-stream|stream_*`.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tabby-io-stream")
        .invoke_handler(tauri::generate_handler![
            stream_write,
            stream_ack,
            stream_end,
            stream_close,
            stream_kill,
            stream_resize
        ])
        .setup(|app, _| {
            registry(app);
            Ok(())
        })
        .build()
}
