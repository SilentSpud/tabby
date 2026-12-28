//! App and window commands (the `app:*` / `window-*` IPC of `app/lib/window.ts` and
//! `app/lib/app.ts` that `@tauri-apps/api/window` does not cover).

use crate::state::{AppState, CliEvent};
use crate::platform::{self, DockMenuItem, JumpListCategory};
use crate::{docking, hotkey, tray, vibrancy, windows};
use serde::Serialize;
use tabby_stream::{Error, Result};
use tabby_system::ConfigState;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

/// Payload of `app_ready`, Electron's `start` message.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub executable: String,
    /// Window label (Electron sent a numeric id).
    #[serde(rename = "windowID")]
    pub window_id: String,
    pub is_main_window: bool,
    pub user_plugins_path: String,
    /// CLI arguments this window was opened with (startup argv, or a second instance that
    /// found no window). Later invocations arrive as `cli` events.
    pub cli: Option<CliEvent>,
    /// The window was opened by the macOS "Preferences" menu item: open the settings.
    pub open_preferences: bool,
}

/// `app:ready`: the frontend booted; returns the bootstrap data.
#[tauri::command]
pub fn app_ready<R: Runtime>(window: WebviewWindow<R>, state: State<'_, AppState>, config: State<'_, ConfigState>) -> Bootstrap {
    let label = window.label().to_string();
    let (cli, open_preferences) = {
        let mut inner = state.inner.lock();
        (inner.pending_cli.remove(&label), inner.pending_preferences.remove(&label))
    };
    Bootstrap {
        executable: std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        is_main_window: state.is_main(&label),
        window_id: label,
        user_plugins_path: config.paths().user_plugins_dir.to_string_lossy().into_owned(),
        cli,
        open_preferences,
    }
}

/// Whether `tabby` is linked onto PATH; `None` where the app doesn't manage that (Windows:
/// the installer; deb/rpm: `/usr/bin`).
#[tauri::command]
pub fn cli_command_status() -> Option<crate::cli_command::CliCommandStatus> {
    crate::cli_command::status()
}

/// Link `tabby` onto PATH, behind the system's password prompt on macOS.
#[tauri::command]
pub async fn cli_command_install() -> Result<crate::cli_command::CliCommandStatus> {
    tauri::async_runtime::spawn_blocking(crate::cli_command::install).await.map_err(|e| Error::other(e.to_string()))?
}

/// Removes the `tabby` link from PATH and returns the new state.
#[tauri::command]
pub async fn cli_command_uninstall() -> Result<crate::cli_command::CliCommandStatus> {
    tauri::async_runtime::spawn_blocking(crate::cli_command::uninstall).await.map_err(|e| Error::other(e.to_string()))?
}

/// `app:new-window`. Returns the new window's label.
#[tauri::command]
pub fn app_new_window<R: Runtime>(app: AppHandle<R>, hidden: Option<bool>) -> Result<String> {
    // Window creation must not happen on the IPC thread on Windows (WebView2 deadlock), so the
    // command is sync and Tauri runs it on the main thread.
    let w = windows::new_window(&app, hidden.unwrap_or(false), None)?;
    Ok(w.label().to_string())
}

/// `app:register-global-hotkey`. Returns the specs that failed to register.
#[tauri::command]
pub fn app_register_global_hotkey<R: Runtime>(app: AppHandle<R>, specs: Vec<String>) -> Vec<String> {
    hotkey::register(&app, &specs)
}

/// Quit the application (closes every window without asking).
#[tauri::command]
pub fn app_quit<R: Runtime>(app: AppHandle<R>) {
    app.state::<AppState>().inner.lock().quit_requested = true;
    app.exit(0);
}

/// Restart the app (`app.relaunch()` + `app.exit()` in Electron): settings that need a restart,
/// plugin installs, updates. Replaces `@tauri-apps/plugin-process`'s `relaunch`.
#[tauri::command]
pub fn app_relaunch<R: Runtime>(app: AppHandle<R>) {
    app.state::<AppState>().inner.lock().quit_requested = true;
    app.restart();
}

/// `app.dock.setMenu` (macOS; a no-op elsewhere). Clicks arrive as the `dock-menu-click` event.
#[tauri::command]
pub fn app_set_dock_menu<R: Runtime>(app: AppHandle<R>, items: Vec<DockMenuItem>) -> Result<()> {
    platform::set_dock_menu(&app, items)
}

/// `app.setJumpList` (Windows; a no-op elsewhere).
#[tauri::command]
pub fn app_set_jump_list<R: Runtime>(app: AppHandle<R>, categories: Vec<JumpListCategory>) -> Result<()> {
    platform::set_jump_list(&app, categories)
}

/// `BrowserWindow.setOpacity`: 0..=1.
#[tauri::command]
pub fn window_set_opacity<R: Runtime>(window: WebviewWindow<R>, opacity: f64) -> Result<()> {
    platform::set_opacity(&window, opacity)
}

/// `setTrafficLightPosition` (macOS; a no-op elsewhere), in points from the top-left corner.
#[tauri::command]
pub fn window_set_traffic_light_position<R: Runtime>(window: WebviewWindow<R>, x: f64, y: f64) -> Result<()> {
    platform::set_traffic_light_position(&window, x, y)
}

/// `window-set-vibrancy`.
#[tauri::command]
pub fn window_set_vibrancy<R: Runtime>(window: WebviewWindow<R>, enabled: bool, kind: Option<String>) {
    vibrancy::apply(&window, enabled, kind.as_deref());
}

/// `window-set-disable-vibrancy-while-dragging`.
#[tauri::command]
pub fn window_set_disable_vibrancy_while_dragging<R: Runtime>(window: WebviewWindow<R>, value: bool) {
    window
        .app_handle()
        .state::<AppState>()
        .with_flags(window.label(), |f| f.disable_vibrancy_while_dragging = value);
}

/// `window-set-dark-mode` (`light`, `dark` or `auto`).
#[tauri::command]
pub fn window_set_dark_mode<R: Runtime>(window: WebviewWindow<R>, mode: String) {
    windows::set_dark_mode(&window, &mode);
}

/// `window-set-progress-bar`: `value` in 0..=1, negative to remove.
#[tauri::command]
pub fn window_set_progress<R: Runtime>(window: WebviewWindow<R>, value: f64) -> Result<()> {
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    let state = if value < 0.0 {
        ProgressBarState {
            status: Some(ProgressBarStatus::None),
            progress: None,
        }
    } else {
        ProgressBarState {
            status: Some(ProgressBarStatus::Normal),
            progress: Some((value.clamp(0.0, 1.0) * 100.0).round() as u64),
        }
    };
    window.set_progress_bar(state)?;
    Ok(())
}

/// `window-flash-frame`: request attention when the window isn't focused; cleared on focus.
#[tauri::command]
pub fn window_flash<R: Runtime>(window: WebviewWindow<R>) -> Result<()> {
    if !window.is_focused().unwrap_or(false) {
        window.request_user_attention(Some(tauri::UserAttentionType::Informational))?;
    }
    Ok(())
}

/// `window-bring-to-front`.
#[tauri::command]
pub fn window_bring_to_front<R: Runtime>(window: WebviewWindow<R>) {
    windows::present(&window);
}

/// Hide the window to the tray instead of minimising or closing it, if `minimizeToTray` is on
/// and a tray can bring it back. Returns whether it did.
#[tauri::command]
pub fn window_hide_to_tray<R: Runtime>(window: WebviewWindow<R>) -> bool {
    let hides = tray::hides_to_tray(window.app_handle());
    if hides {
        windows::hide(&window);
    }
    hides
}

/// A native dialog opened (`open`) or closed, so losing focus to it does not hide the window.
#[tauri::command]
pub fn window_native_dialog(open: bool) {
    docking::set_native_dialog_open(open);
}

/// `DockingService.dock`: apply the docking settings from the config to this window.
#[tauri::command]
pub fn docking_dock<R: Runtime>(window: WebviewWindow<R>) -> Result<()> {
    docking::dock(&window).map_err(Error::from)
}

/// `DockingService.getScreens`.
#[tauri::command]
pub fn docking_get_screens<R: Runtime>(window: WebviewWindow<R>) -> Vec<docking::Screen> {
    docking::screens(&window)
}

/// Move the window back on screen if it is outside every display.
#[tauri::command]
pub fn docking_reposition<R: Runtime>(window: WebviewWindow<R>) {
    docking::reposition_if_offscreen(&window);
}
