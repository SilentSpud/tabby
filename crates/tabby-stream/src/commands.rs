//! Generic stream commands (CONTRACTS 2.1): `stream_write`, `stream_ack`, `stream_resize`,
//! `stream_close`, `stream_kill`, plus `stream_attach` / `stream_exists` for window reloads.

use crate::error::{Error, Result};
use crate::registry::StreamRegistry;
use crate::sink::{ChannelSink, StreamEvent};
use serde::Deserialize;
use std::sync::Arc;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::State;

/// Header carrying the stream id when `stream_write` is invoked with a raw body.
pub const STREAM_ID_HEADER: &str = "x-stream-id";

#[derive(Deserialize)]
#[serde(untagged)]
enum WriteData {
    Bytes(Vec<u8>),
    Text(String),
}

#[derive(Deserialize)]
struct JsonWrite {
    id: u32,
    data: WriteData,
}

/// Decode a `stream_write` request: either a raw body plus the `x-stream-id` header, or JSON
/// `{ id, data: number[] | string }`.
pub fn parse_write_request(request: &Request<'_>) -> Result<(u32, Vec<u8>)> {
    match request.body() {
        InvokeBody::Raw(bytes) => {
            let id = request
                .headers()
                .get(STREAM_ID_HEADER)
                .ok_or_else(|| Error::invalid_argument(format!("missing {STREAM_ID_HEADER} header")))?
                .to_str()
                .map_err(|e| Error::invalid_argument(e.to_string()))?
                .trim()
                .parse::<u32>()
                .map_err(|e| Error::invalid_argument(format!("bad {STREAM_ID_HEADER}: {e}")))?;
            Ok((id, bytes.clone()))
        }
        InvokeBody::Json(value) => {
            let w: JsonWrite = serde_json::from_value(value.clone())?;
            let data = match w.data {
                WriteData::Bytes(b) => b,
                WriteData::Text(s) => s.into_bytes(),
            };
            Ok((w.id, data))
        }
    }
}

/// Write to a stream. Send the bytes as the raw request body (`Uint8Array`) with the id in the
/// `x-stream-id` header, or as JSON `{ id, data: number[] }`. Resolves once the backend took
/// the data (for sockets and SSH channels: once it was written). Concurrent invokes may run
/// in any order, so the frontend serializes writes per stream.
#[tauri::command]
pub async fn stream_write(
    request: Request<'_>,
    registry: State<'_, StreamRegistry>,
) -> Result<()> {
    let (id, data) = parse_write_request(&request)?;
    registry.write_async(id, data).await
}

/// Half-close the write side after all earlier writes (sockets, SSH channels). Output keeps
/// arriving until the remote side closes; `unsupported` for ptys and serial ports.
#[tauri::command]
pub async fn stream_end(id: u32, registry: State<'_, StreamRegistry>) -> Result<()> {
    registry.end(id).await
}

/// Acknowledge `bytes` of consumed output (credit-based backpressure).
#[tauri::command]
pub fn stream_ack(id: u32, bytes: usize, registry: State<'_, StreamRegistry>) {
    registry.ack(id, bytes)
}

/// Tells the backend the terminal's new size; streams without one ignore it.
#[tauri::command]
pub fn stream_resize(
    id: u32,
    cols: u16,
    rows: u16,
    registry: State<'_, StreamRegistry>,
) -> Result<()> {
    registry.resize(id, cols, rows)
}

/// Closes a stream gracefully; the `closed` event follows once it has ended.
#[tauri::command]
pub fn stream_close(id: u32, registry: State<'_, StreamRegistry>) -> Result<()> {
    registry.close(id)
}

/// Kills a stream's process with `signal`; other streams are simply closed.
#[tauri::command]
pub fn stream_kill(
    id: u32,
    signal: Option<String>,
    registry: State<'_, StreamRegistry>,
) -> Result<()> {
    registry.kill(id, signal.as_deref())
}

/// Whether stream `id` is still alive.
#[tauri::command]
pub fn stream_exists(id: u32, registry: State<'_, StreamRegistry>) -> bool {
    registry.contains(id)
}

/// Re-attach a live stream to new channels, e.g. after the window reloaded (replaces Electron's
/// `pty:exists` + resubscribe). Outstanding credit is reset.
#[tauri::command]
pub fn stream_attach(
    id: u32,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    registry: State<'_, StreamRegistry>,
) -> Result<()> {
    registry.attach(id, Arc::new(ChannelSink::new(on_data, on_event)))
}

/// Hold a stream's output for the window that takes it over with `stream_attach`, which replays
/// it. Returns the output bytes sent to the current consumer before the hold.
#[tauri::command]
pub fn stream_hold(id: u32, registry: State<'_, StreamRegistry>) -> Result<u64> {
    registry.hold(id)
}
