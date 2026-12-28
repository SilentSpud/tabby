//! Global hotkey (`app:register-global-hotkey` and `onGlobalHotkey` in `app/lib/app.ts`): show
//! or hide every window, the quake-mode toggle.

use crate::docking;
use crate::state::AppState;
use crate::windows;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tabby_system::ConfigState;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const THROTTLE: Duration = Duration::from_millis(100);

/// Whether a global hotkey is registered, i.e. a hidden window can be brought back without the tray.
static REGISTERED: AtomicBool = AtomicBool::new(false);

/// Whether a global hotkey is registered.
pub fn is_registered() -> bool {
    REGISTERED.load(Ordering::Relaxed)
}

/// Convert an Electron accelerator (what the frontend's `toElectronAccelerator` produces, e.g.
/// `Ctrl+Shift+Space`, `Super+\``, `Command+Alt+T`) into a [`Shortcut`].
pub fn parse_accelerator(spec: &str) -> Result<Shortcut, String> {
    let parts: Vec<String> = spec
        .split('+')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| match p.to_ascii_lowercase().as_str() {
            "cmdorctrl" | "commandorcontrol" => "CommandOrControl".into(),
            "command" | "cmd" | "meta" | "super" | "⌘" => "Super".into(),
            "control" | "ctrl" => "Control".into(),
            "option" | "alt" | "altgr" | "⌥" => "Alt".into(),
            "shift" => "Shift".into(),
            "`" | "backquote" | "§" | "œ" => "Backquote".into(),
            "plus" => "Equal".into(),
            "esc" => "Escape".into(),
            "return" => "Enter".into(),
            "up" => "ArrowUp".into(),
            "down" => "ArrowDown".into(),
            "left" => "ArrowLeft".into(),
            "right" => "ArrowRight".into(),
            _ => p.to_string(),
        })
        .collect();
    // A trailing `+` (Electron's `Ctrl++`) is the plus key.
    let spec = if spec.ends_with("++") {
        format!("{}+Equal", parts.join("+"))
    } else {
        parts.join("+")
    };
    spec.parse::<Shortcut>().map_err(|e| format!("{spec}: {e}"))
}

fn plasma_version<R: Runtime>(app: &AppHandle<R>) -> Option<(u32, u32)> {
    let state = app.state::<AppState>();
    if let Some(v) = state.inner.lock().cached_plasma_version {
        return v;
    }
    let version = std::process::Command::new("plasmashell")
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            parse_version(&text)
        });
    state.inner.lock().cached_plasma_version = Some(version);
    version
}

/// First `major.minor` in a string.
pub fn parse_version(text: &str) -> Option<(u32, u32)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i + 1 < bytes.len() && bytes[i] == b'.' && bytes[i + 1].is_ascii_digit() {
                let major = text[start..i].parse().ok()?;
                let mut j = i + 1;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                let minor = text[i + 1..j].parse().ok()?;
                return Some((major, minor));
            }
        }
        i += 1;
    }
    None
}

/// Environment checks of `shouldRegisterGlobalHotkeys`, separated for testing.
pub fn should_register_with(
    hotkey_hack: Option<bool>,
    linux: bool,
    env: &dyn Fn(&str) -> Option<String>,
    plasma: &dyn Fn() -> Option<(u32, u32)>,
) -> bool {
    if let Some(mode) = hotkey_hack {
        return !mode;
    }
    let wayland = env("XDG_SESSION_TYPE").is_some_and(|v| v.eq_ignore_ascii_case("wayland"))
        || env("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
    let session = [
        env("XDG_CURRENT_DESKTOP"),
        env("DESKTOP_SESSION"),
        env("GDMSESSION"),
    ]
    .map(Option::unwrap_or_default)
    .join(":")
    .to_lowercase();
    let is_plasma = env("KDE_FULL_SESSION").as_deref() == Some("true")
        || session.contains("kde")
        || session.contains("plasma");
    if !linux || !wayland || !is_plasma {
        return true;
    }
    plasma().is_some_and(|v| v >= (6, 6))
}

/// Global shortcuts on KDE Plasma's Wayland session only work from Plasma 6.6.
pub fn should_register<R: Runtime>(app: &AppHandle<R>) -> bool {
    let hack = app.state::<ConfigState>().get("hacks.globalHotkey").and_then(|v| {
        v.as_bool().or_else(|| (!v.is_null()).then_some(true))
    });
    should_register_with(
        hack,
        cfg!(target_os = "linux"),
        &|k| std::env::var(k).ok(),
        &|| plasma_version(app),
    )
}

/// Replace the registered global hotkeys. Returns the specs that could not be registered.
pub fn register<R: Runtime>(app: &AppHandle<R>, specs: &[String]) -> Vec<String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    REGISTERED.store(false, Ordering::Relaxed);
    if !should_register(app) {
        return vec![];
    }
    let mut failed = vec![];
    for spec in specs {
        // One invalid accelerator must not prevent the remaining hotkeys from registering.
        let result = parse_accelerator(spec).and_then(|s| gs.register(s).map_err(|e| e.to_string()));
        if let Err(e) = result {
            log::error!("Could not register the global hotkey {spec}: {e}");
            failed.push(spec.clone());
        }
    }
    REGISTERED.store(specs.len() > failed.len(), Ordering::Relaxed);
    failed
}

/// Plugin handler: throttled to one toggle per 100 ms.
pub fn on_shortcut<R: Runtime>(app: &AppHandle<R>, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }
    {
        let s = app.state::<AppState>();
        let mut inner = s.inner.lock();
        let now = Instant::now();
        if inner.last_hotkey.is_some_and(|t| now.duration_since(t) < THROTTLE) {
            return;
        }
        inner.last_hotkey = Some(now);
    }
    toggle(app);
}

/// `onGlobalHotkey`: hide all windows if one is focused and visible (or, when docked on top,
/// if any is visible); otherwise show all.
pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let windows: Vec<_> = app
        .state::<AppState>()
        .windows()
        .iter()
        .filter_map(|l| app.get_webview_window(l))
        .collect();
    let docked_on_top = windows.iter().any(|w| docking::is_docked_on_top(app, w.label()));
    let present = if docked_on_top {
        windows.iter().any(|w| w.is_visible().unwrap_or(false))
    } else {
        windows
            .iter()
            .any(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false))
    };
    for w in &windows {
        if present {
            windows::hide(w);
        } else {
            windows::present(w);
            if docking::is_docked_on_top(app, w.label()) {
                let _ = docking::dock(w);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn parses_electron_accelerators() {
        for spec in [
            "Ctrl+Space",
            "Ctrl+Shift+T",
            "Super+`",
            "Command+Alt+K",
            "CommandOrControl+F12",
            "Alt+Backquote",
            "Ctrl+Up",
        ] {
            assert!(parse_accelerator(spec).is_ok(), "{spec}: {:?}", parse_accelerator(spec));
        }
        assert!(parse_accelerator("Ctrl+NotAKey").is_err());
        assert_eq!(parse_accelerator("Super+`"), parse_accelerator("Meta+Backquote"));
    }

    #[test]
    fn plasma_version_parsing() {
        assert_eq!(parse_version("plasmashell 6.6.1\n"), Some((6, 6)));
        assert_eq!(parse_version("plasmashell 5.27"), Some((5, 27)));
        assert_eq!(parse_version("nope"), None);
    }

    #[test]
    fn registration_policy() {
        let env_of = |pairs: &[(&str, &str)]| {
            let m: HashMap<String, String> =
                pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            move |k: &str| m.get(k).cloned()
        };
        let plasma = env_of(&[("XDG_SESSION_TYPE", "wayland"), ("XDG_CURRENT_DESKTOP", "KDE")]);
        assert!(!should_register_with(None, true, &plasma, &|| Some((6, 5))));
        assert!(should_register_with(None, true, &plasma, &|| Some((6, 6))));
        assert!(!should_register_with(None, true, &plasma, &|| None));
        assert!(should_register_with(None, false, &plasma, &|| None));
        let gnome = env_of(&[("XDG_SESSION_TYPE", "wayland"), ("XDG_CURRENT_DESKTOP", "GNOME")]);
        assert!(should_register_with(None, true, &gnome, &|| None));
        assert!(!should_register_with(Some(true), false, &gnome, &|| None));
        assert!(should_register_with(Some(false), true, &plasma, &|| None));
    }
}
