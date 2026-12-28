//! Tauri commands of tabby-system (CONTRACTS 2.2: config, keychain, system, fs, process).

use crate::config::ConfigState;
use crate::fs::{DirEntry, FileStat};
use crate::registry::{Hive, RegValue};
use crate::shells::Shell;
use crate::{fonts, fs, info, keychain, process, shells, vault};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use tabby_stream::{blocking, Error, Result};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State, Webview};

/// Event sent to the other windows after one of them saved the config
/// (`host:config-change` in Electron). Payload: the config text.
pub const CONFIG_CHANGE_EVENT: &str = "host:config-change";

// --- http ----------------------------------------------------------------------------------

/// `http_request({method,url,headers,body?,timeoutMs?}) -> {status,statusText,headers,body}`.
/// Made from Rust so it is not subject to the web view's CORS rules.
#[tauri::command]
pub async fn http_request(request: crate::http::HttpRequest) -> Result<crate::http::HttpResponse> {
    crate::http::perform(crate::http::client(), request).await
}

// --- config ----------------------------------------------------------------------------------

/// Path of `config.yaml`, whether or not it exists yet.
#[tauri::command]
pub fn config_path(config: State<'_, ConfigState>) -> String {
    config.paths().config_path.to_string_lossy().into_owned()
}

/// Folder holding `config.yaml`.
#[tauri::command]
pub fn config_dir(config: State<'_, ConfigState>) -> String {
    config.paths().config_dir.to_string_lossy().into_owned()
}

/// The raw YAML, `""` if there is no config yet.
#[tauri::command]
pub fn config_read(config: State<'_, ConfigState>) -> Result<String> {
    config.read_raw()
}

/// Upstream Tabby's (Electron) config YAML, `null` if there is none. Read only: the settings
/// plugin parses it and the user picks what to import.
#[tauri::command]
pub fn config_read_electron(config: State<'_, ConfigState>) -> Result<Option<String>> {
    config.read_electron()
}

/// Save the config atomically (plus `config.yaml.backup`) and send `host:config-change` with
/// the new text to every other window.
///
/// Async so the two fsyncs run on a blocking thread instead of the main (UI) thread. The
/// frontend serializes saves per window, and `write_raw` holds a lock across both files.
#[tauri::command]
pub async fn config_write<R: Runtime>(content: String, webview: Webview<R>) -> Result<()> {
    let app = webview.app_handle().clone();
    let content = blocking(move || {
        app.state::<ConfigState>().write_raw(&content)?;
        Ok(content)
    })
    .await?;
    let sender = webview.label().to_string();
    webview
        .app_handle()
        .emit_filter(CONFIG_CHANGE_EVENT, content, |target| match target {
            EventTarget::WebviewWindow { label }
            | EventTarget::Webview { label }
            | EventTarget::Window { label } => *label != sender,
            _ => false,
        })?;
    Ok(())
}

// --- keychain --------------------------------------------------------------------------------

/// Reads a secret from the OS keychain; `null` if there is no entry.
#[tauri::command]
pub async fn keychain_get(service: String, account: String) -> Result<Option<String>> {
    blocking(move || keychain::get_password(&service, &account)).await
}

/// Stores or replaces a secret in the OS keychain.
#[tauri::command]
pub async fn keychain_set(service: String, account: String, password: String) -> Result<()> {
    blocking(move || keychain::set_password(&service, &account, &password)).await
}

/// `true` if an entry was deleted.
#[tauri::command]
pub async fn keychain_delete(service: String, account: String) -> Result<bool> {
    blocking(move || keychain::delete_password(&service, &account)).await
}

// --- vault (biometric unlock) ----------------------------------------------------------------

/// Whether this machine can unlock the vault by biometrics, and whether that is set up.
#[tauri::command]
pub async fn vault_biometric_status(config: State<'_, ConfigState>) -> Result<vault::Status> {
    let dir = config.paths().config_dir.clone();
    blocking(move || Ok(vault::status(&dir))).await
}

/// Takes the typed passphrase and the current stored vault: a passphrase that doesn't open it is
/// refused before anything is stored.
#[tauri::command]
pub async fn vault_biometric_enroll(passphrase: String, vault: serde_json::Value, config: State<'_, ConfigState>) -> Result<()> {
    let dir = config.paths().config_dir.clone();
    let passphrase = zeroize::Zeroizing::new(passphrase);
    blocking(move || vault::enroll(&dir, &passphrase, &vault)).await
}

/// Shows the OS prompt and starts this window's session; returns nothing to the web view.
#[tauri::command]
pub async fn vault_biometric_unlock<R: Runtime>(
    vault: serde_json::Value,
    remember_for: f64,
    webview: Webview<R>,
    config: State<'_, ConfigState>,
) -> Result<()> {
    let dir = config.paths().config_dir.clone();
    let label = webview.label().to_string();
    let remember_for = std::time::Duration::from_secs_f64((remember_for * 60.0).clamp(0.0, 1e8));
    blocking(move || vault::unlock(&dir, &label, &vault, remember_for)).await
}

/// Forgets the biometric enrolment; `false` if there was none.
#[tauri::command]
pub async fn vault_biometric_disable(config: State<'_, ConfigState>) -> Result<bool> {
    let dir = config.paths().config_dir.clone();
    blocking(move || vault::disable(&dir)).await
}

/// Decrypts the stored vault with this window's unlock session; `locked` if there is none or it expired.
#[tauri::command]
pub async fn vault_session_decrypt<R: Runtime>(vault: serde_json::Value, webview: Webview<R>) -> Result<serde_json::Value> {
    let label = webview.label().to_string();
    blocking(move || vault::session_decrypt(&label, &vault)).await
}

/// Encrypts vault content with this window's session passphrase, reusing the salt of `previous`
/// when it can; `locked` without a session.
#[tauri::command]
pub async fn vault_session_encrypt<R: Runtime>(
    content: serde_json::Value,
    previous: Option<serde_json::Value>,
    webview: Webview<R>,
) -> Result<vault::crypto::StoredVaultV2> {
    let label = webview.label().to_string();
    blocking(move || vault::session_encrypt(&label, &content, previous.as_ref())).await
}

/// Drops this window's unlock session, and with it the passphrase.
#[tauri::command]
pub fn vault_session_end<R: Runtime>(webview: Webview<R>) {
    vault::session_end(webview.label());
}

// --- system ----------------------------------------------------------------------------------

/// The facts Node's `os` module gave the Electron app.
#[tauri::command]
pub fn os_info() -> info::OsInfo {
    info::os_info()
}

/// What `app_info` tells the frontend about this install.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub portable: bool,
    pub config_dir: String,
    pub config_path: String,
    pub user_data_dir: String,
    pub user_plugins_dir: String,
    /// The app executable (Electron's `app.getPath('exe')`).
    pub executable: String,
    pub platform: String,
    pub arch: String,
    /// Development build (`TABBY_DEV` or a debug build).
    pub dev: bool,
    /// Bundled resources (`extras/` lives here), when Tauri knows the directory.
    pub resources_dir: Option<String>,
    /// Directory for logs and caches (Electron's `userData`), same as `user_data_dir`.
    pub data_dir: String,
}

/// Name, version, folders and platform of the running app.
#[tauri::command]
pub fn app_info<R: Runtime>(app: AppHandle<R>, config: State<'_, ConfigState>) -> AppInfo {
    let paths = config.paths();
    let s = |p: &Path| p.to_string_lossy().into_owned();
    AppInfo {
        name: app.package_info().name.clone(),
        version: app.package_info().version.to_string(),
        portable: paths.portable,
        config_dir: s(&paths.config_dir),
        config_path: s(&paths.config_path),
        user_data_dir: s(&paths.user_data_dir),
        user_plugins_dir: s(&paths.user_plugins_dir),
        executable: std::env::current_exe().map(|p| s(&p)).unwrap_or_default(),
        platform: info::node_platform().into(),
        arch: info::node_arch().into(),
        dev: cfg!(debug_assertions) || std::env::var_os("TABBY_DEV").is_some_and(|v| !v.is_empty()),
        resources_dir: app.path().resource_dir().ok().map(|p| s(&p)),
        data_dir: s(&paths.user_data_dir),
    }
}

/// This process's environment variables.
#[tauri::command]
pub fn env_vars() -> BTreeMap<String, String> {
    info::env_vars()
}

/// Font family names, monospace first.
#[tauri::command]
pub async fn fonts_list() -> Result<Vec<String>> {
    blocking(fonts::list).await
}

/// Installed shells (see [`crate::shells`]). `identification` overrides
/// `terminal.identification` from the config.
#[tauri::command]
pub async fn shells_detect(
    identification: Option<String>,
    config: State<'_, ConfigState>,
) -> Result<Vec<Shell>> {
    let identification = identification.or_else(|| config.get_str("terminal.identification"));
    blocking(move || Ok(shells::detect(identification))).await
}

// --- fs --------------------------------------------------------------------------------------

/// `stat` for the frontend; follows symlinks unless `lstat`.
#[tauri::command]
pub async fn fs_stat(path: PathBuf, lstat: Option<bool>) -> Result<FileStat> {
    blocking(move || fs::stat(&path, lstat.unwrap_or(false))).await
}

/// Entries of a folder.
#[tauri::command]
pub async fn fs_read_dir(path: PathBuf) -> Result<Vec<DirEntry>> {
    blocking(move || fs::read_dir(&path)).await
}

/// File contents as raw bytes (`ArrayBuffer` in JS).
#[tauri::command]
pub async fn fs_read_file(
    path: PathBuf,
    offset: Option<u64>,
    length: Option<u64>,
) -> Result<Response> {
    blocking(move || fs::read_file_range(&path, offset, length).map(Response::new)).await
}

#[derive(Deserialize)]
#[serde(untagged)]
enum FileData {
    Bytes(Vec<u8>),
    Text(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteFileJson {
    path: PathBuf,
    data: FileData,
    #[serde(default)]
    append: bool,
    mode: Option<u32>,
}

/// Write a file. Either a raw body (`Uint8Array`) with headers `x-path` (URI-encoded) and
/// optionally `x-append: 1` / `x-mode: <octal>`, or JSON
/// `{ path, data: number[] | string, append?, mode? }`.
#[tauri::command]
pub async fn fs_write_file(request: Request<'_>) -> Result<()> {
    let (path, data, append, mode) = match request.body() {
        InvokeBody::Raw(bytes) => {
            let header = |name: &str| {
                request
                    .headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string)
            };
            let path = header("x-path").ok_or_else(|| Error::invalid_argument("missing x-path header"))?;
            let mode = match header("x-mode") {
                Some(m) => Some(
                    u32::from_str_radix(&m, 8).map_err(|e| Error::invalid_argument(e.to_string()))?,
                ),
                None => None,
            };
            (
                PathBuf::from(fs::percent_decode(&path)?),
                bytes.clone(),
                header("x-append").is_some_and(|v| v == "1" || v == "true"),
                mode,
            )
        }
        InvokeBody::Json(v) => {
            let w: WriteFileJson = serde_json::from_value(v.clone())?;
            let data = match w.data {
                FileData::Bytes(b) => b,
                FileData::Text(t) => t.into_bytes(),
            };
            (w.path, data, w.append, w.mode)
        }
    };
    blocking(move || fs::write_file(&path, &data, append, mode)).await
}

/// `private`: the directory is for the current user only (see [`fs::mkdir_private`]); implies
/// `recursive`.
#[tauri::command]
pub async fn fs_mkdir(path: PathBuf, recursive: Option<bool>, private: Option<bool>) -> Result<()> {
    blocking(move || {
        if private.unwrap_or(false) {
            fs::mkdir_private(&path)
        } else {
            fs::mkdir(&path, recursive.unwrap_or(true))
        }
    })
    .await
}

/// Deletes a file, link or (with `recursive`) a folder tree; a missing path is not an error.
#[tauri::command]
pub async fn fs_remove(path: PathBuf, recursive: Option<bool>) -> Result<()> {
    blocking(move || fs::remove(&path, recursive.unwrap_or(false))).await
}

/// Whether anything is at `path`; a dangling symlink counts.
#[tauri::command]
pub async fn fs_exists(path: PathBuf) -> bool {
    fs::exists(&path)
}

/// The OS temp folder.
#[tauri::command]
pub fn temp_dir() -> String {
    std::env::temp_dir().to_string_lossy().into_owned()
}

// --- process ---------------------------------------------------------------------------------

/// Start a process detached from Tabby (external editor). Returns its pid.
#[tauri::command]
pub async fn process_spawn_detached(
    command: String,
    args: Option<Vec<String>>,
    cwd: Option<String>,
    env: Option<HashMap<String, String>>,
) -> Result<u32> {
    blocking(move || {
        process::spawn_detached(&command, &args.unwrap_or_default(), cwd.as_deref(), env.as_ref())
    })
    .await
}

/// Open a file, folder or URL with the OS default handler.
#[tauri::command]
pub async fn open_path(path: String) -> Result<()> {
    blocking(move || process::open_path(&path)).await
}

/// Whether elevated tabs are possible (Windows 10 1809+, for ConPTY). Elevation goes through
/// the app's own executable (`tabby_pty::elevated`), so there is no helper to look for.
#[tauri::command]
pub fn uac_available() -> bool {
    cfg!(windows) && info::windows_build().is_some_and(|b| b >= process::WIN_BUILD_CONPTY_SUPPORTED)
}

/// `ProcessAPI.uacSpawn`: start `command` elevated and detached, after the UAC prompt (Windows
/// only). Returns its pid.
///
/// Elevated *tabs* do not use this: they are `pty_spawn` with `elevated: true`.
#[tauri::command]
pub async fn uac_spawn(command: String, args: Option<Vec<String>>, cwd: Option<String>) -> Result<u32> {
    #[cfg(windows)]
    return blocking(move || {
        tabby_pty::elevated::spawn_detached(&command, &args.unwrap_or_default(), cwd.as_deref())
    })
    .await;
    #[cfg(not(windows))]
    {
        let _ = (command, args, cwd);
        Err(Error::unsupported("elevated processes are only available on Windows"))
    }
}

// --- registry (Windows) ----------------------------------------------------------------------

#[cfg(windows)]
fn reader() -> Box<dyn crate::registry::RegistryReader> {
    crate::registry::system_registry()
}

#[cfg(not(windows))]
fn unsupported<T>() -> Result<T> {
    Err(Error::unsupported("the registry only exists on Windows"))
}

/// All values of a key as `{ name: { type, value } }`, `null` if the key doesn't exist.
#[tauri::command]
pub fn registry_get_key(hive: Hive, path: String) -> Result<Option<BTreeMap<String, RegValue>>> {
    #[cfg(windows)]
    return Ok(reader().values(hive, &path).map(|v| v.into_iter().collect()));
    #[cfg(not(windows))]
    {
        let _ = (hive, path);
        unsupported()
    }
}

/// Creates a registry key and any missing parents. Windows only.
#[tauri::command]
pub fn registry_create_key(hive: Hive, path: String) -> Result<()> {
    #[cfg(windows)]
    return crate::registry::win::create_key(hive, &path).map_err(Into::into);
    #[cfg(not(windows))]
    {
        let _ = (hive, path);
        unsupported()
    }
}

/// Deletes a key and its subkeys; a missing key is not an error. Windows only.
#[tauri::command]
pub fn registry_delete_key(hive: Hive, path: String) -> Result<()> {
    #[cfg(windows)]
    return crate::registry::win::delete_key(hive, &path).map_err(Into::into);
    #[cfg(not(windows))]
    {
        let _ = (hive, path);
        unsupported()
    }
}

/// Writes a value, creating the key if needed. Windows only.
#[tauri::command]
pub fn registry_set_value(hive: Hive, path: String, name: String, value: RegValue) -> Result<()> {
    #[cfg(windows)]
    return crate::registry::win::set_value(hive, &path, &name, &value).map_err(Into::into);
    #[cfg(not(windows))]
    {
        let _ = (hive, path, name, value);
        unsupported()
    }
}

