//! # tabby-stream
//!
//! The byte-stream layer shared by every Tabby backend crate (pty, ssh channels, tcp, serial,
//! forwarded sockets). It implements CONTRACTS 2.1:
//!
//! * every stream has an `id: u32` in the app-wide [`StreamRegistry`] (managed Tauri state);
//! * output goes to the frontend on a `Channel` as raw binary (`InvokeResponseBody::Raw`, an
//!   `ArrayBuffer` in JS), coalesced to at most [`MAX_CHUNK`] (64 KiB; terminals
//!   [`TERMINAL_MAX_CHUNK`], 512 KiB) or [`FLUSH_INTERVAL`] (16 ms) per message; events go on a second channel as JSON `{ event, data?, position }`
//!   ([`StreamEvent`]). `position` is the number of output bytes sent before the event: the
//!   two channels aren't ordered relative to each other, so the frontend holds an event back
//!   until it has received that many bytes;
//! * credit-based backpressure: producers pause once more than [`MAX_UNACKED`] bytes are
//!   unacknowledged and resume at [`LOW_WATER`] (port of `app/lib/pty.ts`);
//! * generic commands `stream_write`, `stream_ack`, `stream_end` (half-close), `stream_resize`,
//!   `stream_close`, `stream_kill` (plus `stream_exists`, `stream_attach`, `stream_hold`);
//! * [`io`]: any `AsyncRead` + `AsyncWrite` pair as a stream (sockets, serial ports).
//!
//! Every backend crate (pty, ssh, net, serial, plugins, dragout) registers its commands as
//! unprefixed app commands through [`CommandRouter`]; none is a Tauri plugin.
//!
//! ## Implementing a stream
//!
//! A stream kind implements [`StreamBackend`] (the consumer-facing side: write / resize / close /
//! kill) and produces output through the [`StreamOutput`] it is handed at registration:
//!
//! ```no_run
//! use std::sync::Arc;
//! use tabby_stream::{Result, StreamBackend, StreamOptions, StreamOutput, StreamRegistry,
//!                    StreamEvent, ChannelSink};
//!
//! struct Echo { out: StreamOutput }
//!
//! impl StreamBackend for Echo {
//!     fn kind(&self) -> &'static str { "echo" }
//!     fn write(&self, data: &[u8]) -> Result<()> {
//!         self.out.try_push(data.to_vec());
//!         Ok(())
//!     }
//!     fn close(&self) -> Result<()> {
//!         self.out.finish(Some(StreamEvent::exit(Some(0), None)));
//!         Ok(())
//!     }
//!     fn as_any(self: Arc<Self>) -> Arc<dyn std::any::Any + Send + Sync> { self }
//! }
//!
//! fn open(registry: &StreamRegistry, sink: ChannelSink) -> Result<u32> {
//!     let (id, _echo) = registry.open(sink.boxed(), StreamOptions::default(), |out| {
//!         Ok(Arc::new(Echo { out }))
//!     })?;
//!     Ok(id)
//! }
//! ```
//!
//! Producers on their own thread call [`StreamOutput::push_blocking`]; async producers call
//! [`StreamOutput::push`]. Both wait while the stream is paused and return `false` once it has
//! finished. When the underlying resource ends, call [`StreamOutput::finish`] with the final
//! event (`exit` / `error`); the pump flushes pending output, sends that event and `closed`,
//! and removes the stream from the registry. Every stream must eventually call `finish`.
//!
//! An opening command takes the two channels and returns `{ id, ...extra }`:
//!
//! ```ignore
//! #[tauri::command]
//! fn tcp_connect(host: String, port: u16,
//!                on_data: tauri::ipc::Channel, on_event: tauri::ipc::Channel<StreamEvent>,
//!                registry: tauri::State<'_, StreamRegistry>) -> tabby_stream::Result<Opened> { .. }
//! ```
//!
//! ## Registering commands
//!
//! Each crate exposes `pub fn command_set<R: Runtime>() -> CommandSet<R>` built with
//! [`command_set!`], and the app adds it to its [`CommandRouter`] with one line. See
//! [`registration`].

pub mod commands;
pub mod error;
pub mod flow;
pub mod io;
mod output;
pub mod registration;
mod registry;
mod sink;
pub mod utf8;

pub use error::{blocking, Error, Result};
pub use flow::{FlowConfig, FlowControl, LOW_WATER, MAX_UNACKED};
pub use output::{StreamOptions, StreamOutput, FLUSH_INTERVAL, HOLD_LIMIT, MAX_CHUNK, TERMINAL_MAX_CHUNK, UTF8_FLUSH_DELAY};
pub use registration::{CommandRouter, CommandSet};
pub use io::{IoOptions, IoStream};
pub use registry::{BoxFuture, StreamBackend, StreamRegistry};
pub use sink::{ChannelSink, MemorySink, NullSink, StreamEvent, StreamSink};

/// Registry id of a stream (`id: number` on the JS side, CONTRACTS 2.1).
pub type StreamId = u32;

/// This crate's commands.
pub fn command_set<R: tauri::Runtime>() -> CommandSet<R> {
    command_set!(commands; stream_write, stream_ack, stream_end, stream_resize, stream_close,
        stream_kill, stream_exists, stream_attach, stream_hold)
}

#[cfg(test)]
mod io_tests;
#[cfg(test)]
mod tests;
