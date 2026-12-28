//! Docking ("quake mode"), port of `tabby-electron/src/services/docking.service.ts` and the
//! docked-window parts of `app/lib/window.ts`. Settings come from the config:
//! `appearance.dock` (`off`/`top`/`bottom`/`left`/`right`), `dockScreen`, `dockFill`,
//! `dockSpace`, `dockAlwaysOnTop`, `dockHideOnBlur`.

use crate::state::AppState;
use crate::windows::{self, MIN_HEIGHT, MIN_WIDTH};
use rust_i18n::t;
use serde::Serialize;
use std::time::Duration;
use tabby_system::ConfigState;
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

/// A rectangle in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// A display, like Electron's `Display` as `DockingService.getScreens` returned it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screen {
    /// Monitor name (or index); stored as `appearance.dockScreen`.
    pub id: String,
    pub name: String,
    pub bounds: Rect,
    pub work_area: Rect,
    pub scale_factor: f64,
    pub primary: bool,
}

fn rect(pos: &PhysicalPosition<i32>, size: &PhysicalSize<u32>) -> Rect {
    Rect {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    }
}

fn monitor_id(m: &Monitor, index: usize) -> String {
    m.name().cloned().unwrap_or_else(|| index.to_string())
}

fn same_monitor(a: &Monitor, b: &Monitor) -> bool {
    a.name() == b.name() && a.position() == b.position() && a.size() == b.size()
}

/// All displays sorted left to right, then top to bottom.
pub fn screens<R: Runtime>(window: &WebviewWindow<R>) -> Vec<Screen> {
    let primary = window.primary_monitor().ok().flatten();
    let mut monitors = window.available_monitors().unwrap_or_default();
    monitors.sort_by_key(|m| (m.position().x, m.position().y));
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let is_primary = primary.as_ref().is_some_and(|p| same_monitor(p, m));
            let wa = m.work_area();
            Screen {
                id: monitor_id(m, i),
                name: if is_primary {
                    t!("Primary Display").into_owned()
                } else {
                    t!("Display %{number}", number = i + 1).into_owned()
                },
                bounds: rect(m.position(), m.size()),
                work_area: rect(&wa.position, &wa.size),
                scale_factor: m.scale_factor(),
                primary: is_primary,
            }
        })
        .collect()
}

/// Settings that determine the docked bounds.
#[derive(Debug, Clone, PartialEq)]
pub struct DockSettings {
    pub side: String,
    pub fill: f64,
    pub space: f64,
}

/// `ElectronDockingService.dock` bounds computation, in physical pixels.
pub fn dock_bounds(settings: &DockSettings, work_area: Rect, min_size: (u32, u32)) -> Rect {
    let fill = settings.fill.min(1.0);
    let space = settings.space.min(1.0);
    let wa = work_area;
    let (mut w, mut h) = (0u32, 0u32);
    match settings.side.as_str() {
        "left" | "right" => {
            w = min_size.0.max((fill * wa.width as f64).round() as u32);
            h = (wa.height as f64 * space).round() as u32;
        }
        "top" | "bottom" => {
            w = (wa.width as f64 * space).round() as u32;
            h = min_size.1.max((fill * wa.height as f64).round() as u32);
        }
        _ => {}
    }
    let x = match settings.side.as_str() {
        "right" => wa.x + wa.width as i32 - w as i32,
        "left" => wa.x,
        _ => wa.x + (wa.width as f64 / 2.0 * (1.0 - space)).round() as i32,
    };
    let y = match settings.side.as_str() {
        "bottom" => wa.y + wa.height as i32 - h as i32,
        "top" => wa.y,
        _ => wa.y + (wa.height as f64 / 2.0 * (1.0 - space)).round() as i32,
    };
    Rect {
        x,
        y,
        width: w,
        height: h,
    }
}

fn dock_side<R: Runtime>(app: &AppHandle<R>) -> String {
    app.state::<ConfigState>()
        .get_str("appearance.dock")
        .unwrap_or_else(|| "off".into())
}

/// `Window.isDockedOnTop`: the main window, docked, with `dockAlwaysOnTop` (default true).
pub fn is_docked_on_top<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    let config = app.state::<ConfigState>();
    app.state::<AppState>().is_main(label)
        && dock_side(app) != "off"
        && config.get_bool("appearance.dockAlwaysOnTop").unwrap_or(true)
}

/// Dock the window per the config (no-op apart from clearing always-on-top when docking is
/// off or this isn't the main window).
pub fn dock<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let app = window.app_handle();
    let config = app.state::<ConfigState>();
    let side = dock_side(app);
    if side == "off" || !app.state::<AppState>().is_main(window.label()) {
        window.set_always_on_top(false)?;
        return Ok(());
    }
    let wanted = config
        .get("appearance.dockScreen")
        .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()));
    let all = screens(window);
    let screen = wanted
        .and_then(|id| all.iter().find(|s| s.id == id).cloned())
        .or_else(|| current_screen(window, &all))
        .or_else(|| all.first().cloned());
    let Some(screen) = screen else { return Ok(()) };
    let settings = DockSettings {
        side,
        fill: config.get_f64("appearance.dockFill").unwrap_or(0.5),
        space: config.get_f64("appearance.dockSpace").unwrap_or(1.0),
    };
    let min = (
        (MIN_WIDTH * screen.scale_factor).round() as u32,
        (MIN_HEIGHT * screen.scale_factor).round() as u32,
    );
    let bounds = dock_bounds(&settings, screen.work_area, min);
    window.set_always_on_top(config.get_bool("appearance.dockAlwaysOnTop").unwrap_or(true))?;
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize()?;
    }
    window.set_position(PhysicalPosition::new(bounds.x, bounds.y))?;
    window.set_size(PhysicalSize::new(bounds.width, bounds.height))?;
    Ok(())
}

/// The screen under the cursor (`getCurrentScreen`).
fn current_screen<R: Runtime>(window: &WebviewWindow<R>, all: &[Screen]) -> Option<Screen> {
    let cursor = window.cursor_position().ok()?;
    let (cx, cy) = (cursor.x as i32, cursor.y as i32);
    all.iter()
        .find(|s| {
            let b = s.bounds;
            cx >= b.x && cx < b.x + b.width as i32 && cy >= b.y && cy < b.y + b.height as i32
        })
        .cloned()
}

/// Move a window that ended up outside every screen back onto the primary one
/// (`repositionWindow`).
pub fn reposition_if_offscreen<R: Runtime>(window: &WebviewWindow<R>) {
    let Ok(pos) = window.outer_position() else { return };
    let all = screens(window);
    let visible = all.iter().any(|s| {
        let b = s.bounds;
        pos.x >= b.x && pos.x <= b.x + b.width as i32 && pos.y >= b.y && pos.y <= b.y + b.height as i32
    });
    if !visible {
        if let Some(p) = all.iter().find(|s| s.primary).or(all.first()) {
            let _ = window.set_position(PhysicalPosition::new(p.bounds.x, p.bounds.y));
        }
    }
}

/// macOS: hide the dock icon, float above full-screen apps and show on every Space while the
/// main window is docked on top; undo it otherwise (`enableDockedWindowStyles`).
pub fn apply_docked_styles<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    {
        let enabled = is_docked_on_top(app, window.label());
        let state = app.state::<AppState>();
        let mut inner = state.inner.lock();
        if enabled {
            if !inner.dock_hidden {
                let _ = app.set_dock_visibility(false);
                inner.dock_hidden = true;
            }
            drop(inner);
            let _ = window.set_always_on_top(true);
            let _ = window.set_visible_on_all_workspaces(true);
        } else {
            if inner.dock_hidden {
                let _ = app.set_dock_visibility(true);
                inner.dock_hidden = false;
            }
            drop(inner);
            if window.is_always_on_top().unwrap_or(false) {
                let _ = window.set_always_on_top(false);
            }
            let _ = window.set_visible_on_all_workspaces(false);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window);
    }
}

/// Native dialogs the frontend has open (`window_native_dialog`).
static NATIVE_DIALOGS: parking_lot::Mutex<usize> = parking_lot::Mutex::new(0);

/// Counts a native dialog opening or closing; a file chooser or sheet takes focus from the window.
pub fn set_native_dialog_open(open: bool) {
    let mut count = NATIVE_DIALOGS.lock();
    *count = if open { *count + 1 } else { count.saturating_sub(1) };
}

fn native_dialog_open() -> bool {
    *NATIVE_DIALOGS.lock() > 0
}

/// What [`should_hide_on_blur`] decides from.
#[derive(Debug, Clone, Copy, Default)]
pub struct BlurInputs {
    /// Docked, with `dockHideOnBlur`.
    pub docked_hide: bool,
    /// `hideOnBlur`.
    pub hide_on_blur: bool,
    pub tray_available: bool,
    pub hotkey_registered: bool,
    pub dialog_open: bool,
    pub linux: bool,
}

/// Whether losing focus hides the window. Never while a native dialog holds the focus, and
/// `hideOnBlur` only with a way back.
pub fn should_hide_on_blur(i: BlurInputs) -> bool {
    if i.dialog_open {
        return false;
    }
    // On Linux the appindicator library can load with no icon shown (GNOME without the extension)
    let tray = i.tray_available && !i.linux;
    i.docked_hide || (i.hide_on_blur && (tray || i.hotkey_registered))
}

/// Hide the windows when they lose focus to another app: docked ones with `dockHideOnBlur`, any
/// with `hideOnBlur` (a quake-style terminal); see [`should_hide_on_blur`].
pub fn maybe_hide_on_blur<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let config = app.state::<ConfigState>();
    let hide = should_hide_on_blur(BlurInputs {
        docked_hide: dock_side(app) != "off" && config.get_bool("appearance.dockHideOnBlur").unwrap_or(false),
        hide_on_blur: config.get_bool("hideOnBlur").unwrap_or(false),
        tray_available: crate::tray::available(app),
        hotkey_registered: crate::hotkey::is_registered(),
        dialog_open: native_dialog_open(),
        linux: cfg!(target_os = "linux"),
    });
    if !hide {
        return;
    }
    let app = app.clone();
    let label = label.to_string();
    // Focus may be moving to another Tabby window; check once it settled.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let any_focused = app
            .webview_windows()
            .values()
            .any(|w| w.is_focused().unwrap_or(false));
        if any_focused || native_dialog_open() {
            return;
        }
        if let Some(w) = app.get_webview_window(&label) {
            if w.is_enabled().unwrap_or(true) {
                windows::hide(&w);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const WA: Rect = Rect {
        x: 0,
        y: 25,
        width: 1920,
        height: 1055,
    };

    fn s(side: &str, fill: f64, space: f64) -> DockSettings {
        DockSettings {
            side: side.into(),
            fill,
            space,
        }
    }

    #[test]
    fn hide_on_blur_decision() {
        let base = BlurInputs { hide_on_blur: true, ..Default::default() };
        assert!(!should_hide_on_blur(base), "no way back");
        assert!(should_hide_on_blur(BlurInputs { tray_available: true, ..base }));
        assert!(should_hide_on_blur(BlurInputs { hotkey_registered: true, ..base }));
        assert!(!should_hide_on_blur(BlurInputs { tray_available: true, linux: true, ..base }));
        assert!(should_hide_on_blur(BlurInputs { tray_available: true, hotkey_registered: true, linux: true, ..base }));
        assert!(!should_hide_on_blur(BlurInputs { hotkey_registered: true, dialog_open: true, ..base }));
        let docked = BlurInputs { docked_hide: true, ..Default::default() };
        assert!(should_hide_on_blur(docked));
        assert!(!should_hide_on_blur(BlurInputs { dialog_open: true, ..docked }));
        assert!(!should_hide_on_blur(BlurInputs { tray_available: true, hotkey_registered: true, ..Default::default() }));
    }

    #[test]
    fn native_dialog_count_never_underflows() {
        set_native_dialog_open(false);
        assert!(!native_dialog_open());
        set_native_dialog_open(true);
        set_native_dialog_open(true);
        set_native_dialog_open(false);
        assert!(native_dialog_open());
        set_native_dialog_open(false);
        assert!(!native_dialog_open());
    }

    #[test]
    fn top_half() {
        let b = dock_bounds(&s("top", 0.5, 1.0), WA, (400, 300));
        assert_eq!(b, Rect { x: 0, y: 25, width: 1920, height: 528 });
    }

    #[test]
    fn bottom_with_space() {
        let b = dock_bounds(&s("bottom", 0.4, 0.5), WA, (400, 300));
        assert_eq!(b, Rect { x: 480, y: 25 + 1055 - 422, width: 960, height: 422 });
    }

    #[test]
    fn right_respects_min_width() {
        let b = dock_bounds(&s("right", 0.1, 1.0), WA, (400, 300));
        assert_eq!(b, Rect { x: 1920 - 400, y: 25, width: 400, height: 1055 });
    }

    #[test]
    fn left_clamps_fill() {
        let b = dock_bounds(&s("left", 3.0, 0.8), WA, (400, 300));
        assert_eq!(b.width, 1920);
        assert_eq!(b.x, 0);
        assert_eq!(b.height, 844);
        // 1055 / 2 * (1 - 0.8) is 105.49999..., as in JavaScript.
        assert_eq!(b.y, 25 + 105);
    }
}
