//! `pty_*` commands (CONTRACTS 2.2). Writing, resizing, acking and killing use the generic
//! `stream_*` commands from tabby-stream.

use crate::conpty;
use crate::process::ProcessInfo;
use crate::pty::{spawn, PtyStream, SpawnOptions, Spawned};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tabby_stream::{ChannelSink, Error, Result, StreamEvent, StreamRegistry};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, Runtime, State};

fn pty(registry: &StreamRegistry, id: u32) -> Result<Arc<PtyStream>> {
    registry.get_as::<PtyStream>(id)
}

/// `pty_spawn({command, args, cwd, env, cols, rows, useConptyDll, elevated, onData, onEvent}) -> {id, pid, conpty?}`.
///
/// `env` is the complete environment of the new process; omit it to inherit the app's.
/// `useConptyDll` (Windows) uses the downloaded ConPTY when it is installed, else the system's.
/// `elevated` (Windows) runs it as administrator, after the UAC prompt, always on the system's,
/// as does every terminal of an elevated Tabby. `conpty` (Windows) is the one used: `"bundled"`
/// or `"system"`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn pty_spawn<R: Runtime>(
    app: AppHandle<R>,
    command: String,
    args: Option<Vec<String>>,
    cwd: Option<String>,
    env: Option<HashMap<String, String>>,
    cols: Option<u16>,
    rows: Option<u16>,
    use_conpty_dll: Option<bool>,
    elevated: Option<bool>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    registry: State<'_, StreamRegistry>,
) -> Result<Spawned> {
    let elevated = elevated.unwrap_or(false);
    let mut options = SpawnOptions {
        command,
        args: args.unwrap_or_default(),
        cwd,
        env,
        cols,
        rows,
        elevated,
        conpty_dll: None,
    };
    let wants_dll = use_conpty_dll.unwrap_or(false) && !elevated;
    let base = wants_dll.then(|| local_data_dir(&app).ok()).flatten();
    let registry = registry.inner().clone();
    let sink = ChannelSink::new(on_data, on_event).boxed();
    // Spawning can block (fork/exec, ConPTY setup, hashing the DLL); keep it off the async workers.
    tabby_stream::blocking(move || {
        // Held until the DLL is loaded and OpenConsole.exe has started.
        let locked = conpty::choose_for_spawn(wants_dll, base.as_deref());
        options.conpty_dll = locked.as_ref().map(|l| l.dir.clone());
        let (id, stream) = spawn(&registry, sink, options)?;
        drop(locked);
        Ok(Spawned {
            id,
            pid: stream.pid(),
            conpty: stream.conpty(),
        })
    })
    .await
}

/// Process id of the spawned command.
#[tauri::command]
pub fn pty_get_pid(id: u32, registry: State<'_, StreamRegistry>) -> Result<u32> {
    Ok(pty(&registry, id)?.pid())
}

/// Working directory of the shell running in pty `id`, or `null`.
#[tauri::command]
pub async fn pty_get_cwd(id: u32, registry: State<'_, StreamRegistry>) -> Result<Option<String>> {
    Ok(pty(&registry, id)?.cwd())
}

/// Whether the shell has child processes (the "still running" close prompt).
#[tauri::command]
pub async fn pty_has_children(id: u32, registry: State<'_, StreamRegistry>) -> Result<bool> {
    Ok(!pty(&registry, id)?.children().is_empty())
}

/// Child processes of the shell: `{ pid, ppid, command, arguments? }[]`.
#[tauri::command]
pub async fn pty_get_children(
    id: u32,
    registry: State<'_, StreamRegistry>,
) -> Result<Vec<ProcessInfo>> {
    Ok(pty(&registry, id)?.children())
}

/// SIGTERM, then SIGKILL after `timeoutMs` (default 500) if still alive; terminate on Windows.
#[tauri::command]
pub fn pty_graceful_kill(
    id: u32,
    timeout_ms: Option<u64>,
    registry: State<'_, StreamRegistry>,
) -> Result<()> {
    pty(&registry, id)?.graceful_kill(Duration::from_millis(timeout_ms.unwrap_or(500)))
}

fn local_data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    app.path().app_local_data_dir().map_err(Into::into)
}

/// One install or housekeeping pass at a time, across windows.
static CONPTY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// `conpty_status() -> {supported, installed, version, path, previous, downloadSize, source}`
/// for the downloaded ConPTY. Also clears partial downloads and finishes a deferred `conpty_remove`.
#[tauri::command]
pub async fn conpty_status<R: Runtime>(app: AppHandle<R>) -> Result<conpty::Status> {
    let base = local_data_dir(&app)?;
    let _guard = CONPTY_LOCK.lock().await;
    tabby_stream::blocking(move || {
        if cfg!(windows) {
            conpty::housekeeping(&base, &conpty::PINNED, false);
        }
        Ok(conpty::status(&base, &conpty::PINNED))
    })
    .await
}

/// `conpty_install({onProgress}) -> status`: downloads the pinned package from nuget.org,
/// verifies it and installs its conpty.dll and OpenConsole.exe for this architecture.
#[tauri::command]
pub async fn conpty_install<R: Runtime>(
    app: AppHandle<R>,
    on_progress: Channel<conpty::Progress>,
) -> Result<conpty::Status> {
    let arch = conpty::current_arch()
        .filter(|_| cfg!(windows))
        .ok_or_else(|| Error::unsupported("the downloaded ConPTY is only for Windows on x64 or arm64"))?;
    let base = local_data_dir(&app)?;
    let _guard = CONPTY_LOCK.lock().await;
    let client = reqwest::Client::builder()
        .user_agent(concat!("Tabby/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| Error::new("network", e.to_string()))?;
    conpty::install(&client, &base, &conpty::PINNED, arch, |p| {
        let _ = on_progress.send(p);
    })
    .await?;
    tabby_stream::blocking(move || Ok(conpty::status(&base, &conpty::PINNED))).await
}

/// `conpty_remove() -> {pendingRestart}`: deletes every downloaded ConPTY. A DLL in use stays
/// until Tabby exits, and is removed by the next `conpty_status`.
#[tauri::command]
pub async fn conpty_remove<R: Runtime>(app: AppHandle<R>) -> Result<conpty::Removed> {
    if !cfg!(windows) {
        return Err(Error::unsupported("the downloaded ConPTY is only for Windows"));
    }
    let base = local_data_dir(&app)?;
    let _guard = CONPTY_LOCK.lock().await;
    tabby_stream::blocking(move || conpty::remove(&base)).await
}
