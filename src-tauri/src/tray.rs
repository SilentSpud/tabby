//! Tray icon (`enableTray` / `disableTray` in `app/lib/app.ts`): shown while a window is
//! hidden, on Windows and macOS only, unless `hideTray` is set.

use crate::state::AppState;
use crate::windows;
use tabby_system::ConfigState;
use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

const TRAY_ID: &str = "tabby-tray";

/// Tray icon handle, kept as managed state while the tray exists.
pub struct TrayState<R: Runtime>(pub parking_lot::Mutex<Option<TrayIcon<R>>>);

/// Re-evaluate whether the tray should exist after a window was shown or hidden.
pub fn on_visibility_changed<R: Runtime>(app: &AppHandle<R>) {
    let any_hidden = app
        .state::<AppState>()
        .windows()
        .iter()
        .filter_map(|l| app.get_webview_window(l))
        .any(|w| !w.is_visible().unwrap_or(true));
    if any_hidden {
        enable(app);
    } else {
        disable(app);
    }
}

fn enable<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(target_os = "linux")
        || app.state::<ConfigState>().get_bool("hideTray").unwrap_or(false)
    {
        return;
    }
    let state = app.state::<TrayState<R>>();
    let mut tray = state.0.lock();
    if tray.is_some() {
        return;
    }
    match build(app) {
        Ok(t) => *tray = Some(t),
        Err(e) => log::error!("could not create the tray icon: {e}"),
    }
}

fn disable<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(target_os = "linux") {
        return;
    }
    if let Some(state) = app.try_state::<TrayState<R>>() {
        state.0.lock().take();
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
}

fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<TrayIcon<R>> {
    let icon = if cfg!(target_os = "macos") {
        Image::from_bytes(include_bytes!("../icons/tray-darwinTemplate@2x.png"))?
    } else {
        Image::from_bytes(include_bytes!("../icons/tray.png"))?
    };
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(format!("Tabby {}", app.package_info().version))
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                windows::focus_all(tray.app_handle());
            }
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let show = tauri::menu::MenuItem::with_id(app, "tray-show", "Show", true, None::<&str>)?;
        let menu = tauri::menu::Menu::with_items(app, &[&show])?;
        builder = builder.menu(&menu).on_menu_event(|app, event| {
            if event.id() == "tray-show" {
                windows::focus_all(app);
            }
        });
    }
    builder.build(app)
}
