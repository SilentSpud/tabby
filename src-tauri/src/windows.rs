//! Window management, port of `app/lib/window.ts` and the window parts of `app/lib/app.ts`.
//!
//! Events sent to a window (names kept from Electron's `host:*` IPC):
//! `host:window-shown`, `host:window-focused`, `host:window-moved` (debounced 250 ms),
//! `host:window-maximized`, `host:window-unmaximized`, `host:window-enter-full-screen`,
//! `host:window-leave-full-screen`, `host:became-main-window`,
//! `host:display-metrics-changed`, `host:preferences-menu` (macOS menu), `cli` (second
//! instance / deep link, payload [`CliEvent`]).

use crate::cli::{self, Parsed};
use crate::state::{AppState, CliEvent};
use crate::{docking, platform, tray, vibrancy};
use std::time::Duration;
use tabby_system::ConfigState;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// Smallest window width, in logical pixels.
pub const MIN_WIDTH: f64 = 400.0;
/// Smallest window height, in logical pixels.
pub const MIN_HEIGHT: f64 = 300.0;

/// Nothing in Tabby prints, and a print of the webview is a print of the app's UI.
const NO_PRINT_SCRIPT: &str = "window.print = function () {};";

/// The print routes a webview has besides `window.print()` and the keyboard.
fn disable_native_printing<R: Runtime>(window: &WebviewWindow<R>) {
    let result = window.with_webview(|webview| {
        // WebView2's own menu has Print; Tabby shows its own menus, so this one never should.
        #[cfg(windows)]
        unsafe {
            if let Ok(settings) = webview.controller().CoreWebView2().and_then(|core| core.Settings()) {
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
            }
        }
        // WebKitGTK prints whatever asks it to, the init script aside; `true` declines the request.
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::WebViewExt;
            webview.inner().connect_print(|_, _| true);
        }
        // WKWebView prints only through a menu item, and the app menu (`menu.rs`) has none.
        #[cfg(target_os = "macos")]
        let _ = webview;
    });
    if let Err(e) = result {
        log::warn!("could not disable printing in {}: {e}", window.label());
    }
}

/// Parse argv (or a `tabby://` URL among it) for the frontend, as `passCliArguments` did.
pub fn cli_event<R: Runtime>(app: &AppHandle<R>, argv: &[String], cwd: &str, second_instance: bool) -> CliEvent {
    let parsed = match cli::parse_args_or_url(argv, cwd, &app.package_info().version.to_string()) {
        Parsed::Argv(v) => v,
        // `--help` / `--version` in a second instance: nothing to do in the first one.
        _ => cli::empty_argv(),
    };
    CliEvent {
        argv: parsed,
        cwd: cwd.to_string(),
        second_instance,
    }
}

/// Create a window. `cli` is handed to the window through `app_ready`.
pub fn new_window<R: Runtime>(app: &AppHandle<R>, hidden: bool, cli: Option<CliEvent>) -> tauri::Result<WebviewWindow<R>> {
    let state = app.state::<AppState>();
    let config = app.state::<ConfigState>();
    let label = {
        let mut inner = state.inner.lock();
        inner.counter += 1;
        let label = if inner.counter == 1 {
            "main".to_string()
        } else {
            format!("window-{}", inner.counter)
        };
        inner.windows.push(label.clone());
        if hidden {
            inner.start_hidden.insert(label.clone());
        }
        if let Some(cli) = cli {
            inner.pending_cli.insert(label.clone(), cli);
        }
        label
    };

    let native_frame = config.get_str("appearance.frame").as_deref() == Some("native");
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Tabby")
        .inner_size(800.0, 600.0)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .visible(false)
        .transparent(true)
        .accept_first_mouse(true)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        // WebView2's Ctrl+P, F5/Ctrl+R, Ctrl+F, F12 and Alt+Left are browser features that only print,
        // lose every session or navigate away here; the keys still reach the page (Ctrl+P is a shell's).
        .browser_accelerator_keys(false)
        // In every frame, iframes included, before any page or plugin code runs.
        .initialization_script_for_all_frames(NO_PRINT_SCRIPT)
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished {
                on_loaded(&webview);
            }
        });

    #[cfg(target_os = "macos")]
    {
        if !native_frame {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(native_frame);
    }
    #[cfg(windows)]
    {
        // `electronFlags` in the config are Chromium switches; WebView2 is Chromium.
        let flags: Vec<String> = config
            .get("electronFlags")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|f| {
                let f = f.as_array()?;
                let name = f.first()?.as_str()?;
                Some(match f.get(1).and_then(|v| v.as_str()) {
                    Some(value) => format!("--{name}={value}"),
                    None => format!("--{name}"),
                })
            })
            .collect();
        if !flags.is_empty() {
            builder = builder.additional_browser_args(&flags.join(" "));
        }
    }
    // Portable mode keeps everything next to the executable, as Electron kept its storage in
    // `userData`; otherwise the webview uses its default (`%LOCALAPPDATA%\com.silentspud.tabby`, ...).
    if config.paths().portable {
        builder = builder.data_directory(config.paths().user_data_dir.join("webview"));
    }

    let window = builder.build()?;
    disable_native_printing(&window);

    let first = {
        let mut inner = state.inner.lock();
        if inner.main.is_none() {
            inner.main = Some(label.clone());
            true
        } else {
            false
        }
    };
    if first {
        make_main(&window);
    }
    if state.inner.lock().debug {
        window.open_devtools();
    }
    Ok(window)
}

/// Mark a window as the main window (the one that docks).
pub fn make_main<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle();
    app.state::<AppState>().inner.lock().main = Some(window.label().to_string());
    let _ = window.emit_to(window.label(), "host:became-main-window", ());
}

fn on_loaded<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle();
    let state = app.state::<AppState>();
    let label = window.label().to_string();
    let first_load = state.with_flags(&label, |f| !std::mem::replace(&mut f.loaded, true));
    if !first_load {
        return;
    }
    let config = app.state::<ConfigState>();
    #[cfg(target_os = "macos")]
    vibrancy::apply(window, true, None);
    #[cfg(windows)]
    if config.get_bool("appearance.vibrancy").unwrap_or(false) {
        vibrancy::apply(window, true, config.get_str("appearance.vibrancyType").as_deref());
    }
    set_dark_mode(window, config.get_str("appearance.colorSchemeMode").as_deref().unwrap_or("dark"));

    let hidden = state.inner.lock().start_hidden.remove(&label);
    if !hidden {
        present(window);
        let _ = window.set_focus();
        focus_all(app);
    }
}

/// `nativeTheme.themeSource` (Electron only did this on macOS). On Linux it also sets GTK's dark
/// preference, so native context menus and dialogs follow the app's color scheme
/// (see `crate::platform::linux`). Windows keeps following the system, as Electron did.
pub fn set_dark_mode<R: Runtime>(window: &WebviewWindow<R>, mode: &str) {
    if cfg!(any(target_os = "macos", target_os = "linux")) {
        let theme = match mode {
            "light" => Some(tauri::Theme::Light),
            "auto" => None,
            _ => Some(tauri::Theme::Dark),
        };
        #[cfg(target_os = "linux")]
        let _ = window.run_on_main_thread(crate::platform::linux::ensure_gtk_theme_installed);
        let _ = window.set_theme(theme);
    }
}

/// Show and focus a window, applying docked styles (`Window.show` + `moveTop`).
pub fn present<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle();
    docking::apply_docked_styles(app, window);
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = window.emit_to(window.label(), "host:window-shown", ());
    tray::on_visibility_changed(app);
}

/// Hide a window (`Window.hide`).
pub fn hide<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle();
    #[cfg(target_os = "macos")]
    {
        // Keep the dock hidden while docked, but drop always-on-top while invisible.
        if docking::is_docked_on_top(app, window.label()) {
            let _ = window.set_always_on_top(false);
        }
        let _ = app.hide();
    }
    let _ = window.hide();
    tray::on_visibility_changed(app);
}

/// Hide every window (tray menu).
#[cfg(not(target_os = "macos"))]
pub fn hide_all<R: Runtime>(app: &AppHandle<R>) {
    for label in app.state::<AppState>().windows() {
        if let Some(w) = app.get_webview_window(&label) {
            hide(&w);
        }
    }
}

/// Show every window (tray click, `activate`).
pub fn focus_all<R: Runtime>(app: &AppHandle<R>) {
    for label in app.state::<AppState>().windows() {
        if let Some(w) = app.get_webview_window(&label) {
            if w.is_visible().unwrap_or(false) || app.state::<AppState>().inner.lock().flags.get(&label).is_some_and(|f| f.loaded) {
                present(&w);
            }
        }
    }
}

/// `Application.handleSecondInstance`. `tabby toggle-window` toggles like the global hotkey, for
/// desktops where Tabby can't register one (Wayland) and the user binds the command instead.
pub fn handle_second_instance<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    let mut event = cli_event(app, &argv, &cwd, true);
    let state = app.state::<AppState>();
    if cli::command(&event.argv) == Some(cli::TOGGLE_WINDOW) {
        if !state.windows().is_empty() {
            crate::hotkey::toggle(app);
            return;
        }
        event.argv = cli::empty_argv();
    }
    if state.windows().is_empty() {
        if let Err(e) = new_window(app, false, Some(event)) {
            log::error!("could not open a window: {e}");
        }
        return;
    }
    focus_all(app);
    if let Some(label) = state.windows().last() {
        let _ = app.emit_to(label.as_str(), "cli", event);
    }
}

/// Window events from `Builder::on_window_event`.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    let app = window.app_handle();
    let label = window.label().to_string();
    let state = app.state::<AppState>();
    let Some(webview) = app.get_webview_window(&label) else {
        return;
    };
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            // The frontend decides (unsaved tabs, confirmation) through `onCloseRequested`
            // and destroys the window itself.
            api.prevent_close();
        }
        WindowEvent::Destroyed => on_destroyed(app, &label),
        WindowEvent::Focused(true) => {
            let _ = webview.request_user_attention(None);
            let _ = app.emit_to(label.as_str(), "host:window-focused", ());
            vibrancy::reapply_on_focus_change(&webview);
            platform::reapply_traffic_lights(&webview);
        }
        WindowEvent::Focused(false) => {
            vibrancy::reapply_on_focus_change(&webview);
            docking::maybe_hide_on_blur(app, &label);
        }
        WindowEvent::Moved(_) => {
            let generation = state.with_flags(&label, |f| {
                f.move_generation += 1;
                f.move_generation
            });
            let app2 = app.clone();
            let label2 = label.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(250)).await;
                let current = app2.state::<AppState>().with_flags(&label2, |f| f.move_generation);
                if current == generation {
                    let _ = app2.emit_to(label2.as_str(), "host:window-moved", ());
                }
            });
            vibrancy::on_bounds_change(&webview);
        }
        WindowEvent::Resized(_) => {
            // The OS frame's minimise button; the app's own goes through `window_hide_to_tray`.
            if webview.is_minimized().unwrap_or(false) && tray::hides_to_tray(app) {
                hide(&webview);
                return;
            }
            let maximized = webview.is_maximized().unwrap_or(false);
            let fullscreen = webview.is_fullscreen().unwrap_or(false);
            let (was_max, was_full) = state.with_flags(&label, |f| {
                let prev = (f.maximized, f.fullscreen);
                f.maximized = maximized;
                f.fullscreen = fullscreen;
                prev
            });
            if maximized != was_max {
                let name = if maximized { "host:window-maximized" } else { "host:window-unmaximized" };
                let _ = app.emit_to(label.as_str(), name, ());
            }
            if fullscreen != was_full {
                let name = if fullscreen {
                    "host:window-enter-full-screen"
                } else {
                    "host:window-leave-full-screen"
                };
                let _ = app.emit_to(label.as_str(), name, ());
            }
            vibrancy::on_bounds_change(&webview);
            platform::reapply_traffic_lights(&webview);
        }
        WindowEvent::ScaleFactorChanged { .. } => {
            let _ = app.emit("host:display-metrics-changed", ());
        }
        _ => {}
    }
}

fn on_destroyed<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let state = app.state::<AppState>();
    let next_main = {
        let mut inner = state.inner.lock();
        inner.windows.retain(|l| l != label);
        inner.flags.remove(label);
        inner.pending_cli.remove(label);
        inner.pending_preferences.remove(label);
        inner.start_hidden.remove(label);
        if inner.main.as_deref() == Some(label) {
            inner.main = None;
            inner.windows.first().cloned()
        } else {
            None
        }
    };
    if let Some(next) = next_main {
        if let Some(w) = app.get_webview_window(&next) {
            make_main(&w);
            present(&w);
        }
    }
    tray::on_visibility_changed(app);
}
