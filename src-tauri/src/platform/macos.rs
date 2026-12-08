//! macOS parts of [`super`]: window alpha, traffic-light position and the dock menu.
//!
//! This file depends only on `objc2*` and `muda` (no Tauri types), so it can be type-checked
//! for `aarch64-apple-darwin` on another OS without the app's C dependencies; see
//! `docs/migration/notes/app-shell.md`. Every function must run on the main thread.

use std::cell::RefCell;
use std::ffi::c_void;

use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSWindow, NSWindowButton};

/// `NSWindow.alphaValue` (Electron's `BrowserWindow.setOpacity` on macOS).
///
/// # Safety
/// `ns_window` must be a live `NSWindow`, and this must run on the main thread.
pub unsafe fn set_alpha(ns_window: *mut c_void, alpha: f64) {
    let window: &NSWindow = &*ns_window.cast::<NSWindow>();
    window.setAlphaValue(alpha);
}

/// Move the close/minimize/zoom buttons so the close button's top-left is at `(x, y)` (points),
/// the same layout code as tao's `inset_traffic_lights` (Electron's `trafficLightPosition`).
/// AppKit puts the buttons back on some layout passes, so the caller re-applies it after
/// resizes and focus changes.
///
/// # Safety
/// `ns_window` must be a live `NSWindow`, and this must run on the main thread.
pub unsafe fn inset_traffic_lights(ns_window: *mut c_void, x: f64, y: f64) {
    let window: &NSWindow = &*ns_window.cast::<NSWindow>();
    let (Some(close), Some(miniaturize), Some(zoom)) = (
        window.standardWindowButton(NSWindowButton::CloseButton),
        window.standardWindowButton(NSWindowButton::MiniaturizeButton),
        window.standardWindowButton(NSWindowButton::ZoomButton),
    ) else {
        return;
    };
    let Some(container) = close.superview().and_then(|v| v.superview()) else {
        return;
    };

    let close_rect = close.frame();
    let title_bar_height = close_rect.size.height + y;
    let mut title_bar_rect = container.frame();
    title_bar_rect.size.height = title_bar_height;
    title_bar_rect.origin.y = window.frame().size.height - title_bar_height;
    container.setFrame(title_bar_rect);

    let spacing = miniaturize.frame().origin.x - close_rect.origin.x;
    for (i, button) in [close, miniaturize, zoom].iter().enumerate() {
        let mut origin = button.frame().origin;
        origin.x = x + i as f64 * spacing;
        button.setFrameOrigin(origin);
    }
}

thread_local! {
    /// The menu `applicationDockMenu:` returns. Owned here so its `NSMenu` stays alive.
    static DOCK_MENU: RefCell<Option<muda::Menu>> = const { RefCell::new(None) };
}

/// Replace the dock menu (Electron's `app.dock.setMenu`). Items are muda menu items, so a click
/// reaches Tauri's `on_menu_event` with the item's id, like any other menu.
pub fn set_dock_menu(items: &[(String, String)]) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("the dock menu must be set on the main thread")?;
    let menu = muda::Menu::new();
    for (id, label) in items {
        let item = muda::MenuItem::with_id(id.clone(), label, true, None);
        menu.append(&item).map_err(|e| e.to_string())?;
    }
    DOCK_MENU.with(|m| *m.borrow_mut() = Some(menu));
    install_dock_menu_hook(mtm)
}

/// `-[NSApplicationDelegate applicationDockMenu:]`, added to tao's app delegate class.
unsafe extern "C-unwind" fn application_dock_menu(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> *mut c_void {
    DOCK_MENU.with(|m| {
        m.borrow()
            .as_ref()
            .map(|menu| {
                use muda::ContextMenu;
                menu.ns_menu()
            })
            .unwrap_or(std::ptr::null_mut())
    })
}

fn install_dock_menu_hook(mtm: MainThreadMarker) -> Result<(), String> {
    thread_local! {
        static INSTALLED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    if INSTALLED.with(|i| i.get()) {
        return Ok(());
    }
    let app = NSApplication::sharedApplication(mtm);
    let delegate = app.delegate().ok_or("NSApp has no delegate yet")?;
    let object: &AnyObject = delegate.as_ref();
    let class: &AnyClass = object.class();
    // SAFETY: the function has the ABI of an Objective-C method `id (id, SEL, id)`, matching the
    // type encoding `@@:@`. `class_addMethod` leaves an existing implementation alone.
    unsafe {
        let imp: Imp = std::mem::transmute::<
            unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut c_void,
            Imp,
        >(application_dock_menu);
        let added = objc2::ffi::class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            sel!(applicationDockMenu:),
            imp,
            c"@@:@".as_ptr(),
        );
        if !added.as_bool() {
            return Err(format!("{} already implements applicationDockMenu:", class.name().to_string_lossy()));
        }
    }
    INSTALLED.with(|i| i.set(true));
    Ok(())
}
