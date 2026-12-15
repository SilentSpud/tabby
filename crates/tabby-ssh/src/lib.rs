//! SSH and SFTP for Tabby on the `russh` crate.
//!
//! The app registers [`command_set`] in its `CommandRouter` and manages an
//! [`SshManager::with_registry`] on the app-wide `StreamRegistry`. JS invokes the commands
//! unprefixed (`ssh_*` / `sftp_*`); `plugins/tabby-tauri/src/russh/` wraps them in the API of the
//! `russh` npm package (CONTRACTS 2.3). Activated channels and agent connections are
//! `tabby-stream` streams, driven with the generic `stream_*` commands.
//!
//! [`SshManager`] is the Tauri-independent core.

pub mod agent;
pub mod algorithms;
pub mod channel;
pub mod channel_core;
pub mod client;
pub mod commands;
pub mod error;
pub mod forward;
pub mod keys;
pub mod session;
pub mod sftp;
pub mod transport;
pub mod tunnel;

pub use client::SshManager;
pub use error::{Error, Result};

/// This crate's commands.
pub fn command_set<R: tauri::Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(commands;
        ssh_is_pageant_running,
        ssh_key_parse,
        ssh_key_free,
        ssh_connect,
        ssh_client_hold,
        ssh_client_attach,
        ssh_reply,
        ssh_disconnect,
        ssh_ping,
        ssh_auth_none,
        ssh_auth_password,
        ssh_auth_publickey,
        ssh_auth_agent,
        ssh_auth_keyboard_interactive_start,
        ssh_auth_keyboard_interactive_respond,
        ssh_open_session_channel,
        ssh_open_direct_tcpip,
        ssh_tcpip_forward,
        ssh_cancel_tcpip_forward,
        ssh_channel_activate,
        ssh_channel_drop,
        ssh_channel_bridge,
        ssh_channel_request_pty,
        ssh_channel_request_shell,
        ssh_channel_request_exec,
        ssh_channel_request_subsystem,
        ssh_channel_request_env,
        ssh_channel_request_x11,
        ssh_channel_request_agent_forwarding,
        ssh_channel_window_change,
        ssh_channel_signal,
        ssh_forward_start,
        ssh_forward_stop,
        ssh_agent_connect,
        ssh_agent_identities,
        sftp_start,
        sftp_close,
        sftp_read_dir,
        sftp_stat,
        sftp_lstat,
        sftp_mkdir,
        sftp_rmdir,
        sftp_unlink,
        sftp_rename,
        sftp_chmod,
        sftp_readlink,
        sftp_symlink,
        sftp_realpath,
        sftp_open,
        sftp_file_read,
        sftp_file_write,
        sftp_file_flush,
        sftp_file_close,
    )
}
