//! # tabby-system
//!
//! System services for the Tauri backend:
//!
//! * [`paths`] / [`config`]: the config folder (same location as Electron, `TABBY_CONFIG_DIRECTORY`,
//!   portable mode), `config_*` with atomic writes and a parsed snapshot for the backend;
//! * [`keychain`]: `keychain_*`, reading and writing the same entries `keytar` did;
//! * [`vault`]: `vault_biometric_*`, `vault_session_*`: Windows Hello / Touch ID vault unlock;
//! * [`fonts`]: `fonts_list` (monospace first);
//! * [`shells`]: `shells_detect`, the port of `tabby-electron/src/shells/*.ts`;
//! * [`info`]: `os_info`, `app_info`, `env_vars`;
//! * [`fs`]: `fs_*`, `temp_dir`;
//! * [`http`]: `http_request` (outside the web view, so without CORS);
//! * [`process`]: `process_spawn_detached`, `open_path`, `uac_spawn` / `uac_available`;
//! * [`registry`]: `registry_*` (Windows registry, replaces `windows-native-registry`).
//!
//! The app must manage a [`ConfigState`].

pub mod clipboard;
pub mod commands;
pub mod config;
pub mod fonts;
pub mod fs;
pub mod http;
pub mod info;
pub mod keychain;
pub mod paths;
pub mod process;
pub mod registry;
pub mod shells;
pub mod vault;

pub use config::ConfigState;
pub use paths::AppPaths;

/// This crate's commands, for `tabby_stream::CommandRouter`.
pub fn command_set<R: tauri::Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(commands;
        config_path, config_dir, config_read, config_read_electron, config_write,
        keychain_get, keychain_set, keychain_delete,
        vault_biometric_status, vault_biometric_enroll, vault_biometric_unlock, vault_biometric_disable,
        vault_session_decrypt, vault_session_encrypt, vault_session_end,
        os_info, app_info, env_vars, fonts_list, shells_detect,
        fs_stat, fs_read_dir, fs_read_file, fs_write_file, fs_mkdir, fs_remove, fs_exists,
        temp_dir, clipboard_read_files, http_request,
        process_spawn_detached, open_path, uac_available, uac_spawn,
        registry_get_key, registry_create_key, registry_delete_key, registry_set_value)
}
