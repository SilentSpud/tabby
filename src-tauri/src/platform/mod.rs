//! Native window and app features Tauri 2 has no API for, behind the commands
//! `window_set_opacity`, `window_set_traffic_light_position`, `app_set_dock_menu` and
//! `app_set_jump_list` ([`crate::commands`]).
//!
//! | Feature | Linux | macOS | Windows |
//! |---|---|---|---|
//! | opacity | `gtk_widget_set_opacity` (needs a compositor) | `NSWindow.alphaValue` | layered window alpha |
//! | traffic lights | no-op | buttons moved, re-applied on resize/focus | no-op |
//! | dock menu | no-op | `applicationDockMenu:` on the app delegate | no-op |
//! | jump list | no-op | no-op | `ICustomDestinationList` |
//!
//! The no-ops succeed: the frontend calls these on every platform it supports them on, and
//! they have no meaning elsewhere (Electron ignored them too).

use crate::state::AppState;
use serde::Deserialize;
use tabby_stream::Result;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
pub mod windows;

/// Dock menu items are muda menu items whose id is this prefix plus the frontend's id.
pub const DOCK_MENU_ID_PREFIX: &str = "dock-menu:";
/// Sent to a window when a dock menu item is clicked: `{ id }`.
pub const DOCK_MENU_CLICK_EVENT: &str = "dock-menu-click";

/// A macOS dock menu entry from the frontend.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct DockMenuItem {
    pub id: String,
    pub label: String,
}

/// A titled group in the Windows jump list.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct JumpListCategory {
    pub name: String,
    #[serde(default)]
    pub items: Vec<JumpListItem>,
}

/// One jump list shortcut.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct JumpListItem {
    pub title: String,
    /// Command line arguments for the Tabby executable, e.g. `recent 2` or `profile "Name"`.
    pub args: String,
}

/// Electron clamps the opacity to 0..=1; anything else (NaN) means opaque.
pub fn normalize_opacity(value: f64) -> f64 {
    if value.is_nan() {
        1.0
    } else {
        value.clamp(0.0, 1.0)
    }
}

/// `BrowserWindow.setOpacity`.
pub fn set_opacity<R: Runtime>(window: &WebviewWindow<R>, opacity: f64) -> Result<()> {
    let opacity = normalize_opacity(opacity);
    window
        .app_handle()
        .state::<AppState>()
        .with_flags(window.label(), |f| f.opacity = Some(opacity));
    #[cfg(target_os = "linux")]
    {
        let w = window.clone();
        window.run_on_main_thread(move || {
            use gtk::prelude::WidgetExt;
            match w.gtk_window() {
                Ok(gtk_window) => gtk_window.set_opacity(opacity),
                Err(e) => log::warn!("window_set_opacity: {e}"),
            }
        })?;
    }
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        window.run_on_main_thread(move || {
            if let Ok(ns_window) = w.ns_window() {
                // SAFETY: the window is alive (we hold it) and this is the main thread.
                unsafe { macos::set_alpha(ns_window, opacity) };
            }
        })?;
    }
    #[cfg(windows)]
    {
        let hwnd = window.hwnd()?;
        // SAFETY: the handle belongs to a live window.
        unsafe { windows::set_opacity(hwnd.0 as _, opacity) }.map_err(|e| tabby_stream::Error::other(e.to_string()))?;
    }
    Ok(())
}

/// The opacity last set for a window (1.0 by default), for tests and re-application.
pub fn opacity<R: Runtime>(window: &WebviewWindow<R>) -> f64 {
    window
        .app_handle()
        .state::<AppState>()
        .with_flags(window.label(), |f| f.opacity)
        .unwrap_or(1.0)
}

/// `BrowserWindow.setWindowButtonPosition` (macOS); a no-op elsewhere.
pub fn set_traffic_light_position<R: Runtime>(window: &WebviewWindow<R>, x: f64, y: f64) -> Result<()> {
    window
        .app_handle()
        .state::<AppState>()
        .with_flags(window.label(), |f| f.traffic_light = Some((x, y)));
    reapply_traffic_lights(window);
    Ok(())
}

/// Put the traffic lights back where the frontend asked, after AppKit moved them.
pub fn reapply_traffic_lights<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    {
        let position = window
            .app_handle()
            .state::<AppState>()
            .with_flags(window.label(), |f| f.traffic_light);
        if let Some((x, y)) = position {
            let w = window.clone();
            let _ = window.run_on_main_thread(move || {
                if let Ok(ns_window) = w.ns_window() {
                    // SAFETY: the window is alive (we hold it) and this is the main thread.
                    unsafe { macos::inset_traffic_lights(ns_window, x, y) };
                }
            });
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// `app.dock.setMenu` (macOS); a no-op elsewhere. Clicks arrive as [`DOCK_MENU_CLICK_EVENT`].
pub fn set_dock_menu<R: Runtime>(app: &AppHandle<R>, items: Vec<DockMenuItem>) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let items: Vec<(String, String)> = items
            .into_iter()
            .map(|i| (format!("{DOCK_MENU_ID_PREFIX}{}", i.id), i.label))
            .collect();
        app.run_on_main_thread(move || {
            if let Err(e) = macos::set_dock_menu(&items) {
                log::error!("could not set the dock menu: {e}");
            }
        })?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, items);
    Ok(())
}

/// Route a muda menu event to the frontend if it belongs to the dock menu.
/// Returns whether it did.
pub fn handle_dock_menu_event<R: Runtime>(app: &AppHandle<R>, menu_id: &str) -> bool {
    let Some(id) = menu_id.strip_prefix(DOCK_MENU_ID_PREFIX) else {
        return false;
    };
    let state = app.state::<AppState>();
    let target = state.main().or_else(|| state.windows().first().cloned());
    match target {
        Some(label) => {
            let _ = app.emit_to(label.as_str(), DOCK_MENU_CLICK_EVENT, serde_json::json!({ "id": id }));
        }
        None => {
            // Every window is closed (macOS keeps running): open one, like Electron's
            // `app.send` did; the click itself is dropped.
            let _ = crate::windows::new_window(app, false, None);
        }
    }
    true
}

/// `app.setJumpList` (Windows); a no-op elsewhere.
pub fn set_jump_list<R: Runtime>(app: &AppHandle<R>, categories: Vec<JumpListCategory>) -> Result<()> {
    #[cfg(windows)]
    {
        let _ = app;
        let exe = std::env::current_exe()?.to_string_lossy().into_owned();
        let categories: Vec<(&str, Vec<windows::JumpItem<'_>>)> = categories
            .iter()
            .map(|c| {
                let items = c
                    .items
                    .iter()
                    .map(|i| windows::JumpItem {
                        title: &i.title,
                        args: &i.args,
                    })
                    .collect();
                (c.name.as_str(), items)
            })
            .collect();
        let skipped = windows::set_jump_list(&exe, &categories).map_err(|e| tabby_stream::Error::other(e.to_string()))?;
        if !skipped.is_empty() {
            log::warn!("jump list categories removed by the user were skipped: {skipped:?}");
        }
    }
    #[cfg(not(windows))]
    let _ = (app, categories);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opacity_is_clamped() {
        assert_eq!(normalize_opacity(0.5), 0.5);
        assert_eq!(normalize_opacity(-1.0), 0.0);
        assert_eq!(normalize_opacity(3.0), 1.0);
        assert_eq!(normalize_opacity(f64::NAN), 1.0);
    }

    #[test]
    fn payloads_match_the_frontend() {
        // plugins/tabby-tauri/src/services/dockMenu.service.ts
        let items: Vec<DockMenuItem> =
            serde_json::from_value(serde_json::json!([{ "id": "profile-0", "label": "SSH" }])).unwrap();
        assert_eq!(items[0].id, "profile-0");
        let categories: Vec<JumpListCategory> = serde_json::from_value(serde_json::json!([
            { "name": "Recent", "items": [{ "title": "SSH", "args": "recent 0" }] },
            { "name": "Profiles" },
        ]))
        .unwrap();
        assert_eq!(categories[0].items[0].args, "recent 0");
        assert!(categories[1].items.is_empty());
    }
}
