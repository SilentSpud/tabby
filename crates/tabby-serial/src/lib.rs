//! Serial ports as streams: `serial_list()`, `serial_open({...})` and
//! `serial_update({id, baudRate})` (the serial tab's baud-rate picker; Node's `port.update()`).
//!
//! Options mirror what `plugins/tabby-serial/src/api.ts` passes to Node's `SerialPortStream`:
//! `path, baudRate, dataBits (5-8), stopBits (1 | 1.5 | 2), parity, rtscts, xon, xoff, xany`.
//! Differences from Node `serialport`, all rejected with an `unsupported` error rather than
//! silently ignored:
//! * `stopBits: 1.5` (the `serialport` crate has no 1.5; Node supports it only on Windows).
//! * `parity: "mark" | "space"` (no support in the `serialport` crate).
//!
//! On Unix, `xon`, `xoff` and `xany` map to `IXON`, `IXOFF` and `IXANY` individually, as in Node.
//! On Windows the `serialport` crate only has a combined XON/XOFF mode, used when either is set;
//! `xany` is ignored there (as in Node).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tabby_stream::{IoOptions, StreamRegistry, StreamSink};
use tokio_serial::{DataBits, FlowControl, Parity, SerialPort, SerialPortBuilderExt, SerialPortType, StopBits};

mod commands;

pub use commands::command_set;

pub use tabby_stream::StreamId;

/// Failures of the serial commands; reaches the frontend with [`SerialError::kind`] as its code.
#[derive(Debug, thiserror::Error)]
pub enum SerialError {
    #[error("{0}")]
    Serial(#[from] tokio_serial::Error),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    InvalidArgs(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("no open serial port with id {0}")]
    NotFound(StreamId),
    #[error(transparent)]
    Stream(#[from] tabby_stream::Error),
}

impl SerialError {
    /// Stable error code the frontend can match on; a missing device is `noDevice`.
    pub fn kind(&self) -> &str {
        match self {
            SerialError::Serial(e) => match e.kind {
                tokio_serial::ErrorKind::NoDevice => "noDevice",
                tokio_serial::ErrorKind::InvalidInput => "invalidArgument",
                _ => "io",
            },
            SerialError::Io(_) => "io",
            SerialError::InvalidArgs(_) => "invalidArgument",
            SerialError::Unsupported(_) => "unsupported",
            SerialError::NotFound(_) => "notFound",
            SerialError::Stream(e) => &e.kind,
        }
    }
}

tabby_stream::impl_ipc_error_serialize!(SerialError);

/// One entry of `serial_list()`, shaped like Node `serialport`'s `PortInfo`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortInfo {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manufacturer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product: Option<String>,
    /// Lowercase hex, as Node reports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vendor_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product_id: Option<String>,
    /// `usb`, `pci`, `bluetooth` or `unknown`.
    pub port_type: &'static str,
}

/// The ports present now, without Linux `ttyS` entries that have no UART behind them.
pub fn list() -> Result<Vec<PortInfo>, SerialError> {
    Ok(tokio_serial::available_ports()?
        .into_iter()
        .filter(|p| !is_absent_uart(std::path::Path::new("/sys/class/tty"), &p.port_name))
        .map(|p| {
            let mut info = PortInfo {
                path: p.port_name,
                manufacturer: None,
                serial_number: None,
                product: None,
                vendor_id: None,
                product_id: None,
                port_type: "unknown",
            };
            match p.port_type {
                SerialPortType::UsbPort(usb) => {
                    info.port_type = "usb";
                    info.manufacturer = usb.manufacturer;
                    info.serial_number = usb.serial_number;
                    info.product = usb.product;
                    info.vendor_id = Some(format!("{:04x}", usb.vid));
                    info.product_id = Some(format!("{:04x}", usb.pid));
                }
                SerialPortType::PciPort => info.port_type = "pci",
                SerialPortType::BluetoothPort => info.port_type = "bluetooth",
                SerialPortType::Unknown => {}
            }
            info
        })
        .collect())
}

/// Linux registers `ttyS0`..`ttyS31` (8250 driver) whether or not a UART is there; the ones
/// without hardware have `type` 0 (`PORT_UNKNOWN`) in sysfs and fail to open. Listing them gave
/// dozens of dead "Serial" profiles. Other OSes and other port kinds are never skipped.
pub fn is_absent_uart(sys_class_tty: &std::path::Path, port_name: &str) -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    let Some(name) = port_name.strip_prefix("/dev/") else {
        return false;
    };
    std::fs::read_to_string(sys_class_tty.join(name).join("type"))
        .is_ok_and(|t| t.trim() == "0")
}

/// `serial_open` options; defaults match Node `serialport`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialOptions {
    pub path: String,
    pub baud_rate: u32,
    #[serde(default)]
    pub data_bits: Option<u8>,
    #[serde(default)]
    pub stop_bits: Option<f32>,
    #[serde(default)]
    pub parity: Option<String>,
    #[serde(default)]
    pub rtscts: bool,
    #[serde(default)]
    pub xon: bool,
    #[serde(default)]
    pub xoff: bool,
    #[serde(default)]
    pub xany: bool,
}

/// Validated settings for the `serialport` builder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PortSettings {
    pub baud_rate: u32,
    pub data_bits: DataBits,
    pub stop_bits: StopBits,
    pub parity: Parity,
    pub flow_control: FlowControl,
}

impl SerialOptions {
    /// Validates the options, defaulting to 8N1. 1.5 stop bits and mark/space parity are `Unsupported`.
    pub fn settings(&self) -> Result<PortSettings, SerialError> {
        if self.path.is_empty() {
            return Err(SerialError::InvalidArgs("path must not be empty".into()));
        }
        if self.baud_rate == 0 {
            return Err(SerialError::InvalidArgs("baudRate must be positive".into()));
        }
        let data_bits = match self.data_bits.unwrap_or(8) {
            5 => DataBits::Five,
            6 => DataBits::Six,
            7 => DataBits::Seven,
            8 => DataBits::Eight,
            n => return Err(SerialError::InvalidArgs(format!("invalid dataBits {n}"))),
        };
        let stop_bits = match self.stop_bits.unwrap_or(1.0) {
            1.0 => StopBits::One,
            2.0 => StopBits::Two,
            1.5 => return Err(SerialError::Unsupported("1.5 stop bits are not supported".into())),
            x => return Err(SerialError::InvalidArgs(format!("invalid stopBits {x}"))),
        };
        let parity = match self.parity.as_deref().unwrap_or("none") {
            "none" => Parity::None,
            "even" => Parity::Even,
            "odd" => Parity::Odd,
            p @ ("mark" | "space") => {
                return Err(SerialError::Unsupported(format!("{p} parity is not supported")));
            }
            p => return Err(SerialError::InvalidArgs(format!("invalid parity {p}"))),
        };
        // Hardware wins when both are requested, as RTS/CTS and XON/XOFF can't be combined in
        // the serialport crate. On Unix the software flags are then set individually below.
        let flow_control = if self.rtscts {
            FlowControl::Hardware
        } else if self.xon || self.xoff {
            FlowControl::Software
        } else {
            FlowControl::None
        };
        Ok(PortSettings { baud_rate: self.baud_rate, data_bits, stop_bits, parity, flow_control })
    }
}

type Controls = Arc<Mutex<HashMap<StreamId, Box<dyn SerialPort>>>>;

/// Open ports: streams in the registry, plus a cloned handle per port for settings changes.
#[derive(Clone)]
pub struct SerialPorts {
    registry: StreamRegistry,
    controls: Controls,
}

impl SerialPorts {
    /// Ports opened here become streams in `registry`.
    pub fn new(registry: StreamRegistry) -> Self {
        Self { registry, controls: Arc::default() }
    }

    /// The registry that owns the port streams.
    pub fn registry(&self) -> &StreamRegistry {
        &self.registry
    }

    /// Opens the port and registers it as a stream.
    pub fn open(&self, options: &SerialOptions, sink: Arc<dyn StreamSink>) -> Result<StreamId, SerialError> {
        let s = options.settings()?;
        let port = tokio_serial::new(&options.path, s.baud_rate)
            .data_bits(s.data_bits)
            .stop_bits(s.stop_bits)
            .parity(s.parity)
            .flow_control(s.flow_control)
            .open_native_async()?;
        #[cfg(unix)]
        set_software_flow_flags(&port, options)?;
        let control = control_handle(&port)?;
        let (rd, wr) = tokio::io::split(port);
        let controls = self.controls.clone();
        // The control handle shares the device: drop it with the stream, or the port stays
        // open (and exclusively locked) after it closes.
        let mut guard = self.controls.lock().unwrap();
        let options = IoOptions::new("serial").on_close(move |id| {
            controls.lock().unwrap().remove(&id);
        });
        let (id, _) = self.registry.spawn_io(rd, wr, sink, options)?;
        guard.insert(id, control);
        Ok(id)
    }

    /// Changes the baud rate of an open port.
    pub fn update(&self, id: StreamId, baud_rate: u32) -> Result<(), SerialError> {
        if baud_rate == 0 {
            return Err(SerialError::InvalidArgs("baudRate must be positive".into()));
        }
        let mut controls = self.controls.lock().unwrap();
        let control = controls.get_mut(&id).ok_or(SerialError::NotFound(id))?;
        control.set_baud_rate(baud_rate)?;
        Ok(())
    }

    /// Ports currently open.
    pub fn open_count(&self) -> usize {
        self.controls.lock().unwrap().len()
    }
}

/// A second handle to the open port, for settings changes while the stream owns the port.
/// `SerialStream::try_clone` refuses ("Cannot clone Tokio handles"), so the OS handle is
/// duplicated and wrapped as a blocking native port; dropping it closes only the duplicate.
#[cfg(unix)]
fn control_handle(port: &tokio_serial::SerialStream) -> Result<Box<dyn SerialPort>, SerialError> {
    use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, IntoRawFd};
    // SAFETY: the fd belongs to `port`, which is alive here; the duplicate is owned below.
    let owned = unsafe { BorrowedFd::borrow_raw(port.as_raw_fd()) }.try_clone_to_owned()?;
    // SAFETY: `owned` is a fresh descriptor whose ownership moves into the TTYPort.
    Ok(Box::new(unsafe { serialport::TTYPort::from_raw_fd(owned.into_raw_fd()) }))
}

#[cfg(windows)]
fn control_handle(port: &tokio_serial::SerialStream) -> Result<Box<dyn SerialPort>, SerialError> {
    use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, IntoRawHandle};
    // SAFETY: the handle belongs to `port`, which is alive here; the duplicate is owned below.
    let owned = unsafe { BorrowedHandle::borrow_raw(port.as_raw_handle()) }.try_clone_to_owned()?;
    // SAFETY: `owned` is a fresh handle whose ownership moves into the COMPort.
    Ok(Box::new(unsafe { serialport::COMPort::from_raw_handle(owned.into_raw_handle()) }))
}

#[cfg(unix)]
fn set_software_flow_flags(port: &tokio_serial::SerialStream, options: &SerialOptions) -> Result<(), SerialError> {
    use nix::sys::termios::{InputFlags, SetArg, tcgetattr, tcsetattr};
    use std::os::fd::{AsRawFd, BorrowedFd};

    // SAFETY: the fd belongs to `port`, which outlives this call.
    let fd = unsafe { BorrowedFd::borrow_raw(port.as_raw_fd()) };
    let mut termios = tcgetattr(fd).map_err(std::io::Error::from)?;
    termios.input_flags.set(InputFlags::IXON, options.xon);
    termios.input_flags.set(InputFlags::IXOFF, options.xoff);
    termios.input_flags.set(InputFlags::IXANY, options.xany);
    tcsetattr(fd, SetArg::TCSANOW, &termios).map_err(std::io::Error::from)?;
    Ok(())
}

#[cfg(test)]
mod tests;
