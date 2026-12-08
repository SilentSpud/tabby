//! `pty_*` commands (CONTRACTS 2.2). Writing, resizing, acking and killing use the generic
//! `stream_*` commands from tabby-stream.

use crate::process::ProcessInfo;
use crate::pty::{spawn, PtyStream, SpawnOptions, Spawned};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tabby_stream::{ChannelSink, Result, StreamEvent, StreamRegistry};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

fn pty(registry: &StreamRegistry, id: u32) -> Result<Arc<PtyStream>> {
    registry.get_as::<PtyStream>(id)
}

/// `pty_spawn({command, args, cwd, env, cols, rows, onData, onEvent}) -> {id, pid}`.
///
/// `env` is the complete environment of the new process; omit it to inherit the app's.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn pty_spawn(
    command: String,
    args: Option<Vec<String>>,
    cwd: Option<String>,
    env: Option<HashMap<String, String>>,
    cols: Option<u16>,
    rows: Option<u16>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<StreamEvent>,
    registry: State<'_, StreamRegistry>,
) -> Result<Spawned> {
    let options = SpawnOptions {
        command,
        args: args.unwrap_or_default(),
        cwd,
        env,
        cols,
        rows,
    };
    let registry = registry.inner().clone();
    let sink = ChannelSink::new(on_data, on_event).boxed();
    // Spawning can block (fork/exec, ConPTY setup); keep it off the async workers.
    tauri::async_runtime::spawn_blocking(move || {
        let (id, stream) = spawn(&registry, sink, options)?;
        Ok(Spawned {
            id,
            pid: stream.pid(),
        })
    })
    .await
    .map_err(|e| tabby_stream::Error::other(e.to_string()))?
}

/// Process id of the spawned command.
#[tauri::command]
pub fn pty_get_pid(id: u32, registry: State<'_, StreamRegistry>) -> Result<u32> {
    Ok(pty(&registry, id)?.pid())
}

/// The innermost process of a chain of single children (`getTruePID`).
#[tauri::command]
pub async fn pty_get_true_pid(id: u32, registry: State<'_, StreamRegistry>) -> Result<u32> {
    Ok(pty(&registry, id)?.true_pid())
}

/// Whether pty `id` is still running (`pty:exists`).
#[tauri::command]
pub fn pty_exists(id: u32, registry: State<'_, StreamRegistry>) -> bool {
    pty(&registry, id).is_ok_and(|p| !p.has_exited())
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
