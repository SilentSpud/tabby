//! Tauri commands, `plugin:tabby-serial|serial_*`.

use serde::Serialize;
use tabby_io_stream::{ChannelSink, StreamEvent, StreamId, StreamRegistry};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, State};

use crate::{PortInfo, SerialError, SerialOptions};

struct Serial(StreamRegistry);

#[derive(Serialize)]
struct Opened {
    id: StreamId,
}

#[tauri::command]
async fn serial_list() -> Result<Vec<PortInfo>, SerialError> {
    tokio::task::spawn_blocking(crate::list)
        .await
        .map_err(|e| SerialError::Io(std::io::Error::other(e)))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn serial_open(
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
    serial: State<'_, Serial>,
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
    let id = crate::open(&serial.0, &options, ChannelSink::new(on_data, on_event))?;
    Ok(Opened { id })
}

/// `.plugin(tabby_serial::init())`. Also add `tabby_io_stream::init()` for `stream_*`.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tabby-serial")
        .invoke_handler(tauri::generate_handler![serial_list, serial_open])
        .setup(|app, _| {
            app.manage(Serial(tabby_io_stream::registry(app)));
            Ok(())
        })
        .build()
}
