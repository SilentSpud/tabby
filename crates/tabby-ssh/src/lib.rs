//! SSH and SFTP for Tabby on the `russh` crate, as a Tauri plugin.
//!
//! The app crate adds it with one line, `.plugin(tabby_ssh::init())`, and grants
//! `tabby-ssh:default` in its capability file. JS invokes the commands as
//! `plugin:tabby-ssh|ssh_*` / `plugin:tabby-ssh|sftp_*`; `tabby-tauri/src/russh/`
//! wraps them in the API of the `russh` npm package (CONTRACTS 2.3).
//!
//! [`SshManager`] is the Tauri-independent core; [`stream`] is a stand-in for
//! `tabby-stream` until that crate lands.

pub mod agent;
pub mod algorithms;
pub mod channel;
pub mod client;
pub mod commands;
pub mod error;
pub mod forward;
pub mod keys;
pub mod sftp;
pub mod stream;
pub mod transport;

pub use client::SshManager;
pub use error::{Error, Result};

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

/// Plugin name: the JS command prefix is `plugin:tabby-ssh|`.
pub const PLUGIN_NAME: &str = "tabby-ssh";

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .invoke_handler(tauri::generate_handler![
            commands::ssh_supported_algorithms,
            commands::ssh_is_pageant_running,
            commands::ssh_key_parse,
            commands::ssh_key_free,
            commands::ssh_public_key_parse,
            commands::ssh_connect,
            commands::ssh_reply,
            commands::ssh_disconnect,
            commands::ssh_auth_none,
            commands::ssh_auth_password,
            commands::ssh_auth_publickey,
            commands::ssh_auth_agent,
            commands::ssh_auth_keyboard_interactive_start,
            commands::ssh_auth_keyboard_interactive_respond,
            commands::ssh_open_session_channel,
            commands::ssh_open_direct_tcpip,
            commands::ssh_tcpip_forward,
            commands::ssh_cancel_tcpip_forward,
            commands::ssh_channel_activate,
            commands::ssh_channel_drop,
            commands::ssh_channel_bridge,
            commands::ssh_channel_request_pty,
            commands::ssh_channel_request_shell,
            commands::ssh_channel_request_exec,
            commands::ssh_channel_request_subsystem,
            commands::ssh_channel_request_env,
            commands::ssh_channel_request_x11,
            commands::ssh_channel_request_agent_forwarding,
            commands::ssh_channel_window_change,
            commands::ssh_channel_signal,
            commands::ssh_stream_write,
            commands::ssh_stream_ack,
            commands::ssh_stream_eof,
            commands::ssh_stream_resize,
            commands::ssh_stream_close,
            commands::ssh_forward_start,
            commands::ssh_forward_stop,
            commands::ssh_agent_connect,
            commands::sftp_start,
            commands::sftp_close,
            commands::sftp_read_dir,
            commands::sftp_stat,
            commands::sftp_lstat,
            commands::sftp_mkdir,
            commands::sftp_rmdir,
            commands::sftp_unlink,
            commands::sftp_rename,
            commands::sftp_chmod,
            commands::sftp_readlink,
            commands::sftp_symlink,
            commands::sftp_realpath,
            commands::sftp_open,
            commands::sftp_file_read,
            commands::sftp_file_write,
            commands::sftp_file_flush,
            commands::sftp_file_close,
        ])
        .setup(|app, _api| {
            app.manage(SshManager::new());
            Ok(())
        })
        .build()
}
