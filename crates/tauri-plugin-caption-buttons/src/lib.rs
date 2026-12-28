//! Window buttons the page draws itself that behave like Windows' own: snap layouts over
//! maximize (Windows 11), hover and press states, and minimize/maximize/restore/close on click.
//!
//! The page reports where its buttons are with `set_buttons` (physical pixels of its viewport,
//! i.e. CSS pixels times `devicePixelRatio`) whenever they move, and styles them from the
//! [`STATE_EVENT`] (Windows) or its own `:hover`/`:active` (elsewhere). On Windows the buttons'
//! mouse input goes to an invisible window over them, so their `click` handlers only see the
//! keyboard there; the plugin performs the action. `guest-js/index.ts` wires this up.
//!
//! ```ignore
//! tauri::Builder::default().plugin(tauri_plugin_caption_buttons::init())
//! ```
//!
//! Elsewhere `set_buttons` does nothing.

use serde::{Deserialize, Serialize};
use tauri::plugin::TauriPlugin;
use tauri::webview::PageLoadEvent;
use tauri::{Runtime, Webview};

#[cfg(windows)]
mod windows;

/// Sent to the webview when a button's hover or press state changes: [`State`].
pub const STATE_EVENT: &str = "caption-buttons://state";

/// A native caption button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Minimize,
    /// Also restore, on a maximized window.
    Maximize,
    Close,
}

/// Where a button is, in physical pixels of the webview.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct ButtonRect {
    pub button: Button,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// The button under the mouse, and the one held down (which stays pressed while the mouse
/// leaves it, as Windows' own do).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct State {
    pub hovered: Option<Button>,
    pub pressed: Option<Button>,
}

#[cfg_attr(not(windows), allow(dead_code))]
type Listener = Box<dyn Fn(Option<Button>, Option<Button>)>;

/// Put the window buttons of `webview`'s window at `buttons`; none removes them.
pub fn set_buttons<R: Runtime>(webview: &Webview<R>, buttons: Vec<ButtonRect>) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        let window = webview.window();
        let hwnd = window.hwnd()?.0 as isize;
        let origin = webview.position()?;
        let webview = webview.clone();
        let rects = buttons
            .iter()
            .map(|b| {
                let (left, top) = (origin.x + b.x, origin.y + b.y);
                let rect = ::windows::Win32::Foundation::RECT {
                    left,
                    top,
                    right: left + b.width.max(0),
                    bottom: top + b.height.max(0),
                };
                (b.button, rect)
            })
            .collect();
        window.run_on_main_thread(move || {
            let listener = move || -> Listener {
                Box::new(move |hovered, pressed| {
                    use tauri::Emitter;
                    let _ = webview.emit_to(webview.label(), STATE_EVENT, State { hovered, pressed });
                })
            };
            // SAFETY: the main thread owns the window.
            if let Err(e) = unsafe { windows::set_buttons(hwnd as _, rects, listener) } {
                log::warn!("caption buttons: {e}");
            }
        })?;
    }
    #[cfg(not(windows))]
    let _ = (webview, buttons);
    Ok(())
}

mod commands {
    use super::*;

    #[tauri::command]
    pub fn set_buttons<R: Runtime>(webview: Webview<R>, buttons: Vec<ButtonRect>) -> tauri::Result<()> {
        super::set_buttons(&webview, buttons)
    }
}

/// The plugin. Buttons placed by a page are cleared when the webview starts loading another.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("caption-buttons")
        .invoke_handler(tauri::generate_handler![commands::set_buttons])
        // A new page has not placed its buttons yet; the old ones would take clicks for it.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                if let Err(e) = set_buttons(webview, Vec::new()) {
                    log::debug!("caption buttons: {e}");
                }
            }
        })
        .build()
}
