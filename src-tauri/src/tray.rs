//! Tray icon (`enableTray` / `disableTray` in `app/lib/app.ts`): shown while a window is
//! hidden, or always with `alwaysShowTray`; never with `hideTray`. Linux gets one only when asked
//! for (`alwaysShowTray` or `minimizeToTray`) and an appindicator library is installed.

use crate::state::AppState;
use crate::windows;
#[cfg(not(target_os = "macos"))]
use rust_i18n::t;
use tabby_system::ConfigState;
use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

const TRAY_ID: &str = "tabby-tray";

/// Tray icon handle, kept as managed state while the tray exists.
pub struct TrayState<R: Runtime>(pub parking_lot::Mutex<Option<TrayIcon<R>>>);

fn setting<R: Runtime>(app: &AppHandle<R>, key: &str) -> bool {
    app.state::<ConfigState>().get_bool(key).unwrap_or(false)
}

/// Whether a tray icon may exist at all. `minimizeToTray` only hides windows when it may, so a
/// hidden window can always be brought back.
pub fn available<R: Runtime>(app: &AppHandle<R>) -> bool {
    available_with(
        setting(app, "hideTray"),
        setting(app, "alwaysShowTray") || setting(app, "minimizeToTray") || setting(app, "hideOnBlur"),
        cfg!(target_os = "linux"),
        indicator_available,
    )
}

/// [`available`] without the app, for testing.
pub fn available_with(hide: bool, asked: bool, linux: bool, indicator: fn() -> bool) -> bool {
    !hide && (!linux || (asked && indicator()))
}

/// tray-icon panics on Linux when neither appindicator library loads; check first.
#[cfg(target_os = "linux")]
fn indicator_available() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        ["libayatana-appindicator3.so.1", "libappindicator3.so.1"].iter().any(|name| {
            // SAFETY: the same libraries tray-icon loads; their initialisers have no preconditions.
            unsafe { libloading::Library::new(*name) }.is_ok()
        })
    })
}

#[cfg(not(target_os = "linux"))]
fn indicator_available() -> bool {
    true
}

/// `minimizeToTray`, when a tray can bring the window back.
pub fn hides_to_tray<R: Runtime>(app: &AppHandle<R>) -> bool {
    setting(app, "minimizeToTray") && available(app)
}

/// Re-evaluate whether the tray should exist after a window was shown or hidden, or the config
/// changed.
pub fn on_visibility_changed<R: Runtime>(app: &AppHandle<R>) {
    let any_hidden = app
        .state::<AppState>()
        .windows()
        .iter()
        .filter_map(|l| app.get_webview_window(l))
        .any(|w| !w.is_visible().unwrap_or(true));
    if available(app) && (any_hidden || setting(app, "alwaysShowTray")) {
        enable(app);
    } else {
        disable(app);
    }
}

fn enable<R: Runtime>(app: &AppHandle<R>) {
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
        builder = builder.menu(&menu(app)?).on_menu_event(|app, event| match event.id().as_ref() {
            "tray-show" => windows::focus_all(app),
            "tray-hide" => windows::hide_all(app),
            "tray-quit" => {
                app.state::<AppState>().inner.lock().quit_requested = true;
                app.exit(0);
            }
            _ => {}
        });
    }
    builder.build(app)
}

/// The tray icon's context menu (none on macOS, where a click focuses the windows). Quit is
/// here because with `minimizeToTray` closing a window no longer quits.
#[cfg(not(target_os = "macos"))]
fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let show = MenuItem::with_id(app, "tray-show", t!("Show"), true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "tray-hide", t!("Hide"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", t!("Quit"), true, None::<&str>)?;
    Menu::with_items(app, &[&show, &hide, &PredefinedMenuItem::separator(app)?, &quit])
}

/// Rebuild the menu of an existing tray icon in the current language (main thread).
pub fn rebuild_menu<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(not(target_os = "macos"))]
    if let Some(state) = app.try_state::<TrayState<R>>() {
        if let Some(tray) = state.0.lock().as_ref() {
            if let Err(e) = menu(app).and_then(|m| tray.set_menu(Some(m))) {
                log::error!("could not rebuild the tray menu: {e}");
            }
        }
    }
    #[cfg(target_os = "macos")]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::available_with;

    #[test]
    fn tray_availability() {
        let yes = || true;
        let no = || false;
        assert!(available_with(false, false, false, yes));
        assert!(!available_with(true, true, false, yes));
        // Linux: opt-in, and only with an appindicator library.
        assert!(!available_with(false, false, true, yes));
        assert!(available_with(false, true, true, yes));
        assert!(!available_with(false, true, true, no));
    }
}
