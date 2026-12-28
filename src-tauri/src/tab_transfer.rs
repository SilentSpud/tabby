//! The window handoff of a tab moving to another window (docs/tabs-across-windows.md). Tokens are
//! opaque JSON here and stay in memory: the source window stores one for the target, which takes
//! it, recreates the tab and reports back through `tab_transfer_done`.
//!
//! Events: `tab-transfer` (to the target: tokens are waiting) and `tab-transfer-result` (to the
//! source: `{ id, ok, error? }`).

use tabby_stream::{Error, Result};
use crate::state::AppState;
use crate::windows;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, State, WebviewWindow};

/// Event telling a window that tokens are waiting for it.
pub const TRANSFER_EVENT: &str = "tab-transfer";
/// Event telling the source window how a transfer ended.
pub const RESULT_EVENT: &str = "tab-transfer-result";

struct Pending {
    id: u64,
    source: String,
    target: String,
    token: Value,
    taken: bool,
}

#[derive(Default)]
struct Inner {
    next_id: u64,
    pending: Vec<Pending>,
}

/// Managed as Tauri state.
#[derive(Default)]
pub struct TabTransfers {
    inner: Mutex<Inner>,
}

impl TabTransfers {
    fn add(&self, source: &str, target: &str, token: Value) -> u64 {
        let mut inner = self.inner.lock();
        inner.next_id += 1;
        let id = inner.next_id;
        inner.pending.push(Pending {
            id,
            source: source.to_string(),
            target: target.to_string(),
            token,
            taken: false,
        });
        id
    }

    fn take(&self, target: &str) -> Vec<IncomingTransfer> {
        let mut inner = self.inner.lock();
        inner
            .pending
            .iter_mut()
            .filter(|p| p.target == target && !p.taken)
            .map(|p| {
                p.taken = true;
                IncomingTransfer {
                    id: p.id,
                    source: p.source.clone(),
                    token: std::mem::take(&mut p.token),
                }
            })
            .collect()
    }

    /// Withdraws a token the target hasn't taken. `false` once taken or finished: the result is
    /// on its way and the source must wait for it.
    fn cancel(&self, id: u64) -> bool {
        let mut inner = self.inner.lock();
        match inner.pending.iter().position(|p| p.id == id) {
            Some(i) if !inner.pending[i].taken => {
                inner.pending.remove(i);
                true
            }
            _ => false,
        }
    }

    /// Forgets a transfer; returns its source window.
    fn finish(&self, id: u64) -> Option<String> {
        let mut inner = self.inner.lock();
        let i = inner.pending.iter().position(|p| p.id == id)?;
        Some(inner.pending.remove(i).source)
    }
}

/// A token handed to the target window.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IncomingTransfer {
    pub id: u64,
    pub source: String,
    pub token: Value,
}

/// A window a tab can be moved to.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub label: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TransferResult {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Wayland clients can't read the global cursor or window positions, nor place windows.
fn positions_unknown() -> bool {
    cfg!(target_os = "linux")
        && std::env::var_os("WAYLAND_DISPLAY").is_some()
        && !std::env::var("GDK_BACKEND").is_ok_and(|b| b.starts_with("x11"))
}

fn contains(origin: PhysicalPosition<i32>, size: tauri::PhysicalSize<u32>, x: f64, y: f64) -> bool {
    let (left, top) = (f64::from(origin.x), f64::from(origin.y));
    x >= left && y >= top && x < left + f64::from(size.width) && y < top + f64::from(size.height)
}

/// The other windows a tab can move to, for the tab's context menu.
#[tauri::command]
pub fn tab_transfer_windows<R: Runtime>(window: WebviewWindow<R>, state: State<'_, AppState>) -> Vec<WindowInfo> {
    let app = window.app_handle();
    state
        .windows()
        .into_iter()
        .filter(|label| label != window.label())
        .filter_map(|label| {
            let w = app.get_webview_window(&label)?;
            Some(WindowInfo {
                title: w.title().unwrap_or_default(),
                label,
            })
        })
        .collect()
}

/// The other Tabby window under the mouse cursor, if any (never on Wayland).
#[tauri::command]
pub fn tab_transfer_window_at<R: Runtime>(window: WebviewWindow<R>, state: State<'_, AppState>) -> Option<String> {
    if positions_unknown() {
        return None;
    }
    let app = window.app_handle();
    let cursor = app.cursor_position().ok()?;
    state.windows().into_iter().find(|label| {
        if label == window.label() {
            return false;
        }
        let Some(w) = app.get_webview_window(label) else {
            return false;
        };
        let visible = w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false);
        match (visible, w.outer_position(), w.outer_size()) {
            (true, Ok(origin), Ok(size)) => contains(origin, size, cursor.x, cursor.y),
            _ => false,
        }
    })
}

/// Hands `token` to window `target`, or to a new window placed under the cursor. Returns the
/// transfer id that `tab-transfer-result` reports on.
#[tauri::command]
pub fn tab_transfer_send<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, TabTransfers>,
    target: Option<String>,
    token: Value,
) -> Result<u64> {
    let app = window.app_handle();
    let target = match target {
        Some(label) => {
            if app.get_webview_window(&label).is_none() {
                return Err(Error::not_found(format!("no window {label}")));
            }
            label
        }
        // Sync command, so it runs on the main thread: creating a window from the IPC thread
        // deadlocks WebView2.
        None => open_window_at_cursor(app)?,
    };
    let id = transfers.add(window.label(), &target, token);
    let _ = app.emit_to(target.as_str(), TRANSFER_EVENT, ());
    Ok(id)
}

fn open_window_at_cursor<R: Runtime>(app: &AppHandle<R>) -> Result<String> {
    let w = windows::new_window(app, false, None)?;
    if !positions_unknown() {
        if let Ok(cursor) = app.cursor_position() {
            // Puts the new window's tab bar under the cursor.
            let scale = w.scale_factor().unwrap_or(1.0);
            let x = cursor.x - 80.0 * scale;
            let y = cursor.y - 16.0 * scale;
            let _ = w.set_position(PhysicalPosition::new(x as i32, y as i32));
        }
    }
    Ok(w.label().to_string())
}

/// The tokens waiting for this window.
#[tauri::command]
pub fn tab_transfer_take<R: Runtime>(window: WebviewWindow<R>, transfers: State<'_, TabTransfers>) -> Vec<IncomingTransfer> {
    transfers.take(window.label())
}

/// Withdraws a transfer the target hasn't taken yet. `false` if it was taken: wait for the result.
#[tauri::command]
pub fn tab_transfer_cancel(transfers: State<'_, TabTransfers>, id: u64) -> bool {
    transfers.cancel(id)
}

/// The target recreated the tab (`ok`) or gave up: tells the source.
#[tauri::command]
pub fn tab_transfer_done<R: Runtime>(
    app: AppHandle<R>,
    transfers: State<'_, TabTransfers>,
    id: u64,
    ok: bool,
    error: Option<String>,
) {
    if let Some(source) = transfers.finish(id) {
        let _ = app.emit_to(source.as_str(), RESULT_EVENT, TransferResult { id, ok, error });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tokens_are_taken_once_by_their_target() {
        let t = TabTransfers::default();
        let a = t.add("main", "window-2", json!({ "type": "a" }));
        let b = t.add("main", "window-3", json!({ "type": "b" }));
        assert_eq!(t.take("window-3").iter().map(|x| x.id).collect::<Vec<_>>(), vec![b]);
        let taken = t.take("window-2");
        assert_eq!(taken, vec![IncomingTransfer { id: a, source: "main".into(), token: json!({ "type": "a" }) }]);
        assert!(t.take("window-2").is_empty());
    }

    #[test]
    fn cancel_only_before_the_target_took_it() {
        let t = TabTransfers::default();
        let a = t.add("main", "window-2", json!(1));
        assert!(t.cancel(a));
        assert!(t.take("window-2").is_empty());
        let b = t.add("main", "window-2", json!(2));
        t.take("window-2");
        assert!(!t.cancel(b), "taken: the source waits for the result");
        assert_eq!(t.finish(b).as_deref(), Some("main"));
        assert!(!t.cancel(b), "finished: the result is on its way");
        assert_eq!(t.finish(b), None);
    }

    #[test]
    fn contains_uses_outer_bounds() {
        let origin = PhysicalPosition::new(100, 50);
        let size = tauri::PhysicalSize::new(800, 600);
        assert!(contains(origin, size, 100.0, 50.0));
        assert!(contains(origin, size, 899.0, 649.0));
        assert!(!contains(origin, size, 900.0, 300.0));
        assert!(!contains(origin, size, 99.0, 300.0));
    }
}
