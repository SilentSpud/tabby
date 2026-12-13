//! Window vibrancy / blur (`Window.setVibrancy` in `app/lib/window.ts`, glasstron), with the
//! `window-vibrancy` crate:
//!
//! * Windows 11: acrylic (Electron's `setBackgroundMaterial('acrylic')`), re-applied on focus
//!   changes; Windows 10: acrylic for `fluent`, blur-behind otherwise. `mica` from Windows 11
//!   (21H2) on, which falls back to the above on Windows 10.
//! * macOS: `NSVisualEffectMaterial::FullScreenUI` (Electron's `fullscreen-ui`).
//! * Linux: no compositor-independent blur exists; the window is already transparent, so
//!   only the background colour changes (as in Electron).

use crate::state::AppState;
use std::time::Duration;
use tauri::{Manager, Runtime, WebviewWindow};

/// Windows 11 22H2, from which acrylic is the system backdrop material.
pub const WIN11_BUILD: u32 = 22621;

/// Windows 11 21H2, the first with Mica.
pub const MICA_BUILD: u32 = 22000;

fn is_windows11() -> bool {
    tabby_system::info::windows_build().is_some_and(|b| b >= WIN11_BUILD)
}

fn is_mica(kind: Option<&str>) -> bool {
    kind == Some("mica") && tabby_system::info::windows_build().is_some_and(|b| b >= MICA_BUILD)
}

/// Apply vibrancy without recording it as the user's choice. Returns whether it is acrylic.
fn set_effect<R: Runtime>(window: &WebviewWindow<R>, enabled: bool, kind: Option<&str>) -> bool {
    #[cfg(windows)]
    {
        use window_vibrancy::{apply_acrylic, apply_blur, apply_mica, clear_acrylic, clear_blur, clear_mica};
        let mica = is_mica(kind);
        let fluent = !mica && (is_windows11() || kind == Some("fluent"));
        let _ = clear_acrylic(window);
        let _ = clear_blur(window);
        let _ = clear_mica(window);
        if enabled {
            let result = if mica {
                apply_mica(window, None)
            } else if fluent {
                apply_acrylic(window, None)
            } else {
                apply_blur(window, None)
            };
            if let Err(e) = result {
                log::error!("Failed to set window vibrancy: {e}");
            }
        }
        enabled && fluent
    }
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
        let _ = kind;
        let _ = clear_vibrancy(window);
        if enabled {
            if let Err(e) = apply_vibrancy(
                window,
                NSVisualEffectMaterial::FullScreenUI,
                Some(NSVisualEffectState::Active),
                None,
            ) {
                log::error!("Failed to set window vibrancy: {e}");
            }
        }
        false
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = kind;
        let color = if enabled {
            tauri::window::Color(0, 0, 0, 0)
        } else {
            tauri::window::Color(0x13, 0x1d, 0x27, 0xff)
        };
        let _ = window.set_background_color(Some(color));
        false
    }
}

/// `window_set_vibrancy`.
pub fn apply<R: Runtime>(window: &WebviewWindow<R>, enabled: bool, kind: Option<&str>) {
    let fluent = set_effect(window, enabled, kind);
    let app = window.app_handle();
    app.state::<AppState>().with_flags(window.label(), |f| {
        f.vibrancy = Some((enabled, kind.map(str::to_string)));
        f.fluent_vibrancy = fluent;
    });
}

/// Windows 11 drops acrylic when focus changes; put it back. Mica dims itself while unfocused
/// by design and is left alone.
pub fn reapply_on_focus_change<R: Runtime>(window: &WebviewWindow<R>) {
    if !cfg!(windows) || !is_windows11() {
        return;
    }
    let last = window
        .app_handle()
        .state::<AppState>()
        .with_flags(window.label(), |f| f.vibrancy.clone());
    if let Some((true, kind)) = last.filter(|(_, kind)| !is_mica(kind.as_deref())) {
        set_effect(window, true, kind.as_deref());
    }
}

/// `hacks.disableVibrancyWhileDragging`: acrylic makes dragging slow on some machines; turn it
/// off while the window moves and back on 50 ms after the last move.
pub fn on_bounds_change<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle();
    let state = app.state::<AppState>();
    let (active, generation, kind) = state.with_flags(window.label(), |f| {
        let active = f.disable_vibrancy_while_dragging
            && f.fluent_vibrancy
            && matches!(f.vibrancy, Some((true, _)));
        if active {
            f.drag_generation += 1;
        }
        (active, f.drag_generation, f.vibrancy.clone().and_then(|v| v.1))
    });
    if !active {
        return;
    }
    set_effect(window, false, None);
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let current = window
            .app_handle()
            .state::<AppState>()
            .with_flags(window.label(), |f| f.drag_generation);
        if current == generation {
            set_effect(&window, true, kind.as_deref());
        }
    });
}
