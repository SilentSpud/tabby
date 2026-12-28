//! Backend state shared by the window, hotkey, docking and tray code.

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

/// Payload of the `cli` event (Electron sent `argv, cwd, secondInstance` as three arguments).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliEvent {
    pub argv: Value,
    pub cwd: String,
    pub second_instance: bool,
}

/// What Rust remembers about a window between events.
#[derive(Debug, Clone, Default)]
pub struct WindowFlags {
    pub maximized: bool,
    pub fullscreen: bool,
    /// Last vibrancy the user asked for: (enabled, type).
    pub vibrancy: Option<(bool, Option<String>)>,
    pub fluent_vibrancy: bool,
    pub disable_vibrancy_while_dragging: bool,
    /// Generation counter for debouncing `Moved`.
    pub move_generation: u64,
    /// Generation counter for re-enabling vibrancy after a drag.
    pub drag_generation: u64,
    /// The page loaded at least once (the window may be shown).
    pub loaded: bool,
    /// Last `window_set_opacity` value (`None`: never set, opaque).
    pub opacity: Option<f64>,
    /// Last `window_set_traffic_light_position` (macOS), re-applied after AppKit layouts.
    pub traffic_light: Option<(f64, f64)>,
}

/// The data behind [`AppState`]'s lock.
#[derive(Default)]
pub struct Inner {
    /// Window labels in creation order.
    pub windows: Vec<String>,
    pub main: Option<String>,
    /// Windows created hidden (`--hidden`), not shown on page load.
    pub start_hidden: HashSet<String>,
    /// CLI arguments for a window, handed out by `app_ready`.
    pub pending_cli: HashMap<String, CliEvent>,
    /// Windows opened by the macOS "Preferences" menu item while no window existed; `app_ready`
    /// tells them to open the settings (Electron sent `host:preferences-menu` after creating it).
    pub pending_preferences: HashSet<String>,
    pub flags: HashMap<String, WindowFlags>,
    pub counter: u32,
    pub last_hotkey: Option<Instant>,
    pub quit_requested: bool,
    pub dock_hidden: bool,
    pub cached_plasma_version: Option<Option<(u32, u32)>>,
    /// Open DevTools in new windows (`--debug`).
    pub debug: bool,
}

/// Managed as Tauri state.
#[derive(Default)]
pub struct AppState {
    pub inner: Mutex<Inner>,
}

impl AppState {
    /// Whether `label` is the main window.
    pub fn is_main(&self, label: &str) -> bool {
        self.inner.lock().main.as_deref() == Some(label)
    }

    /// Window labels in creation order.
    pub fn windows(&self) -> Vec<String> {
        self.inner.lock().windows.clone()
    }

    /// Label of the main window, if one exists.
    pub fn main(&self) -> Option<String> {
        self.inner.lock().main.clone()
    }

    /// Runs `f` on a window's flags under the state lock, creating them if missing.
    pub fn with_flags<T>(&self, label: &str, f: impl FnOnce(&mut WindowFlags) -> T) -> T {
        let mut inner = self.inner.lock();
        f(inner.flags.entry(label.to_string()).or_default())
    }
}
