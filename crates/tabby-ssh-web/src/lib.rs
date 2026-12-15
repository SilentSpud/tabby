//! The desktop SSH client (`crates/tabby-ssh`) for the browser build: russh compiled to
//! WebAssembly, answering the same `ssh_*` / `sftp_*` / `stream_*` commands so that the russh
//! shim (`plugins/tabby-tauri/src/russh`) and the tabby-ssh plugin run unchanged in tabby-web. The
//! connection runs end to end in the page; the connection gateway only relays ciphertext.
//!
//! [`client::WebSsh`] is the target-independent core (tested natively against OpenSSH);
//! `wasm` is its JavaScript binding.

pub mod channel;
pub mod client;
pub mod error;
mod rt;

// Shared with the desktop crate, which keeps their tests
#[path = "../../tabby-ssh/src/algorithms.rs"]
pub mod algorithms;
#[path = "../../tabby-ssh/src/channel_core.rs"]
pub mod channel_core;
#[path = "../../tabby-ssh/src/keys.rs"]
pub mod keys;
#[path = "../../tabby-ssh/src/session.rs"]
pub mod session;
#[path = "../../tabby-ssh/src/sftp.rs"]
pub mod sftp;
#[path = "../../tabby-ssh/src/tunnel.rs"]
pub mod tunnel;

#[cfg(target_arch = "wasm32")]
mod wasm;

pub use client::{Host, Reply, WebSsh};
pub use error::{Error, Result};
