//! `serial_*` app commands (CONTRACTS 2.2). Writing, acking and closing ports use the generic
//! `stream_*` commands from tabby-stream.

use serde::Serialize;
use tabby_stream::{ChannelSink, StreamEvent};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Runtime, State};

use crate::{PortInfo, SerialError, SerialOptions, SerialPorts, StreamId};

/// This crate's commands. The app also manages a [`SerialPorts`] built on its `StreamRegistry`.
pub fn command_set<R: Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(crate::commands; serial_list, serial_open, serial_update)
}

#[derive(Serialize)]
pub struct Opened {
    id: StreamId,
}

#[tauri::command]
pub async fn serial_list() -> Result<Vec<PortInfo>, SerialError> {
    tokio::task::spawn_blocking(crate::list)
        .await
        .map_err(|e| SerialError::Io(std::io::Error::other(e)))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn serial_open(
    path: String,
    baud_rate: u32,
    data_bits: Option<u8>,
    stop_bits: Option<f32>,
    parity: Option<String>,
    rtscts: Option<bool>,
    xon: Option<bool>,
    xoff: Option<bool>,
    xany: Option<bool>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    serial: State<'_, SerialPorts>,
) -> Result<Opened, SerialError> {
    let options = SerialOptions {
        path,
        baud_rate,
        data_bits,
        stop_bits,
        parity,
        rtscts: rtscts.unwrap_or(false),
        xon: xon.unwrap_or(false),
        xoff: xoff.unwrap_or(false),
        xany: xany.unwrap_or(false),
    };
    let id = serial.open(&options, ChannelSink::new(on_data, on_event).boxed())?;
    Ok(Opened { id })
}

/// Change the baud rate of an open port (`port.update({baudRate})` in Node `serialport`).
#[tauri::command]
pub async fn serial_update(id: StreamId, baud_rate: u32, serial: State<'_, SerialPorts>) -> Result<(), SerialError> {
    serial.update(id, baud_rate)
}
