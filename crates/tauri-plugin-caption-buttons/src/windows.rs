//! The Win32 side: an invisible child window over the page's buttons, above the webview.
//!
//! Windows 11 shows snap layouts when hit-testing finds a maximize button, so this window
//! answers `WM_NCHITTEST` with `HTMINBUTTON`, `HTMAXBUTTON` and `HTCLOSE` over the buttons (as
//! Windows Terminal's drag bar does). It then gets the non-client mouse messages for them and
//! handles them itself: `DefWindowProc` would paint old-style buttons over the page. It paints
//! nothing, so the page shows through.
//!
//! Only raw handles cross into this module, so its `windows` crate version need not match
//! Tauri's.

use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::sync::OnceLock;

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, ScreenToClient, SetWindowRgn, RGN_OR};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, FindWindowExW, GetParent, GetWindowLongPtrW, IsZoomed, PostMessageW,
    RegisterClassW, SetWindowLongPtrW, SetWindowPos, ShowWindow, CREATESTRUCTW, GWLP_USERDATA, HTCLOSE,
    HTMAXBUTTON, HTMINBUTTON, HTTRANSPARENT, HWND_TOP, SC_CLOSE, SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, WINDOW_EX_STYLE, WM_NCCREATE, WM_NCDESTROY, WM_NCHITTEST,
    WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_NCRBUTTONDOWN,
    WM_NCRBUTTONUP, WM_SIZE, WM_SYSCOMMAND, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS,
};

use crate::{Button, Listener};

const SUBCLASS_ID: usize = 0xCA9_B770;

struct State {
    buttons: RefCell<Vec<(Button, RECT)>>,
    hovered: Cell<Option<Button>>,
    pressed: Cell<Option<Button>>,
    tracking: Cell<bool>,
    listener: Listener,
}

impl Button {
    fn hit_test(self) -> u32 {
        match self {
            Button::Minimize => HTMINBUTTON,
            Button::Maximize => HTMAXBUTTON,
            Button::Close => HTCLOSE,
        }
    }

    fn from_hit_test(code: usize) -> Option<Self> {
        match code as u32 {
            HTMINBUTTON => Some(Button::Minimize),
            HTMAXBUTTON => Some(Button::Maximize),
            HTCLOSE => Some(Button::Close),
            _ => None,
        }
    }
}

/// The sink's window class, registered once per process under a name that includes this
/// crate's version, so two copies of the crate don't share one window procedure.
fn class() -> PCWSTR {
    static CLASS: OnceLock<HSTRING> = OnceLock::new();
    let name = CLASS.get_or_init(|| {
        let name = HSTRING::from(format!("CaptionButtons-{}", env!("CARGO_PKG_VERSION")));
        // SAFETY: the class name and procedure live as long as the process.
        unsafe {
            let class = WNDCLASSW {
                lpfnWndProc: Some(sink_proc),
                hInstance: GetModuleHandleW(None).unwrap_or_default().into(),
                lpszClassName: PCWSTR(name.as_ptr()),
                ..Default::default()
            };
            RegisterClassW(&class);
        }
        name
    });
    PCWSTR(name.as_ptr())
}

/// Put the buttons at `buttons` (physical pixels of `parent`'s client area), creating the sink
/// with `listener` the first time. No buttons hides it.
///
/// # Safety
/// `parent` must be a live top-level window owned by the calling thread.
pub unsafe fn set_buttons(
    parent: *mut c_void,
    buttons: Vec<(Button, RECT)>,
    listener: impl FnOnce() -> Listener,
) -> windows::core::Result<()> {
    let parent = HWND(parent);
    let sink = match FindWindowExW(Some(parent), None, class(), None) {
        Ok(sink) => sink,
        Err(_) if buttons.is_empty() => return Ok(()),
        Err(_) => {
            let state = Box::into_raw(Box::new(State {
                buttons: RefCell::default(),
                hovered: Cell::new(None),
                pressed: Cell::new(None),
                tracking: Cell::new(false),
                listener: listener(),
            }));
            let created = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                class(),
                None,
                WS_CHILD | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(GetModuleHandleW(None)?.into()),
                Some(state as *const c_void),
            );
            match created {
                Ok(sink) => {
                    let _ = SetWindowSubclass(parent, Some(parent_proc), SUBCLASS_ID, sink.0 as usize);
                    sink
                }
                Err(e) => {
                    drop(Box::from_raw(state));
                    return Err(e);
                }
            }
        }
    };
    let state = &*(GetWindowLongPtrW(sink, GWLP_USERDATA) as *const State);
    let Some(bounds) = union(&buttons) else {
        *state.buttons.borrow_mut() = buttons;
        let _ = ShowWindow(sink, SW_HIDE);
        state.update(None, None);
        return Ok(());
    };
    let local: Vec<_> = buttons.iter().map(|&(b, r)| (b, offset(r, -bounds.left, -bounds.top))).collect();
    let region = CreateRectRgn(0, 0, 0, 0);
    for (_, r) in &local {
        let part = CreateRectRgn(r.left, r.top, r.right, r.bottom);
        CombineRgn(Some(region), Some(region), Some(part), RGN_OR);
        let _ = DeleteObject(part.into());
    }
    *state.buttons.borrow_mut() = local;
    // Above the webview and Tauri's resize window, which raise themselves on resizes.
    SetWindowPos(
        sink,
        Some(HWND_TOP),
        bounds.left,
        bounds.top,
        bounds.right - bounds.left,
        bounds.bottom - bounds.top,
        SWP_NOACTIVATE | SWP_SHOWWINDOW,
    )?;
    // The system owns the region once this succeeds.
    if SetWindowRgn(sink, Some(region), true) == 0 {
        let _ = DeleteObject(region.into());
    }
    Ok(())
}

fn offset(r: RECT, dx: i32, dy: i32) -> RECT {
    RECT { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy }
}

/// The smallest rectangle around the non-empty `buttons`.
pub(crate) fn union(buttons: &[(crate::Button, RECT)]) -> Option<RECT> {
    buttons.iter().map(|(_, r)| *r).filter(|r| r.right > r.left && r.bottom > r.top).reduce(|a, b| RECT {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    })
}

/// The button at `point` (sink coordinates).
pub(crate) fn button_at(buttons: &[(crate::Button, RECT)], point: POINT) -> Option<crate::Button> {
    buttons
        .iter()
        .find(|(_, r)| point.x >= r.left && point.x < r.right && point.y >= r.top && point.y < r.bottom)
        .map(|(b, _)| *b)
}

impl State {
    fn update(&self, hovered: Option<Button>, pressed: Option<Button>) {
        if self.hovered.replace(hovered) != hovered || self.pressed.replace(pressed) != pressed {
            (self.listener)(hovered, pressed);
        }
    }
}

/// Tauri raises its resize window over a frameless window's children on every `WM_SIZE`; this
/// runs after it (the later subclass) and puts the buttons back on top.
unsafe extern "system" fn parent_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    sink: usize,
) -> LRESULT {
    let result = DefSubclassProc(hwnd, msg, wparam, lparam);
    match msg {
        WM_SIZE => {
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
            let _ = SetWindowPos(HWND(sink as *mut c_void), Some(HWND_TOP), 0, 0, 0, 0, flags);
        }
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(parent_proc), SUBCLASS_ID);
        }
        _ => {}
    }
    result
}

unsafe extern "system" fn sink_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_NCCREATE {
        let create = &*(lparam.0 as *const CREATESTRUCTW);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let data = GetWindowLongPtrW(hwnd, GWLP_USERDATA);
    if data == 0 {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    if msg == WM_NCDESTROY {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        drop(Box::from_raw(data as *mut State));
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let state = &*(data as *const State);
    let button = Button::from_hit_test(wparam.0);
    match msg {
        WM_NCHITTEST => {
            let mut point = POINT { x: (lparam.0 & 0xFFFF) as i16 as i32, y: (lparam.0 >> 16) as i16 as i32 };
            let _ = ScreenToClient(hwnd, &mut point);
            let hit = button_at(&state.buttons.borrow(), point);
            LRESULT(hit.map_or(HTTRANSPARENT as isize, |b| b.hit_test() as isize))
        }
        WM_NCMOUSEMOVE => {
            if !state.tracking.replace(true) {
                let mut track = TRACKMOUSEEVENT {
                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut track);
            }
            // A press stays on its button while the mouse is elsewhere, as Windows' own do.
            state.update(button, state.pressed.get());
            LRESULT(0)
        }
        WM_NCMOUSELEAVE => {
            state.tracking.set(false);
            state.update(None, None);
            LRESULT(0)
        }
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            state.update(button, button);
            LRESULT(0)
        }
        WM_NCLBUTTONUP => {
            let pressed = state.pressed.get();
            state.update(button, None);
            if let (Some(button), true) = (button, pressed == button) {
                if let Ok(parent) = GetParent(hwnd) {
                    let command = match button {
                        Button::Minimize => SC_MINIMIZE,
                        Button::Maximize if IsZoomed(parent).as_bool() => SC_RESTORE,
                        Button::Maximize => SC_MAXIMIZE,
                        Button::Close => SC_CLOSE,
                    };
                    let _ = PostMessageW(Some(parent), WM_SYSCOMMAND, WPARAM(command as usize), LPARAM(0));
                }
            }
            LRESULT(0)
        }
        // No system menu from the buttons.
        WM_NCRBUTTONDOWN | WM_NCRBUTTONUP => LRESULT(0),
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }

    #[test]
    fn finds_buttons_and_their_bounds() {
        let buttons =
            [(Button::Minimize, r(0, 0, 40, 38)), (Button::Maximize, r(40, 0, 80, 38)), (Button::Close, r(80, 0, 120, 38))];
        assert_eq!(union(&buttons), Some(r(0, 0, 120, 38)));
        assert_eq!(button_at(&buttons, POINT { x: 39, y: 0 }), Some(Button::Minimize));
        assert_eq!(button_at(&buttons, POINT { x: 40, y: 37 }), Some(Button::Maximize));
        assert_eq!(button_at(&buttons, POINT { x: 119, y: 10 }), Some(Button::Close));
        assert_eq!(button_at(&buttons, POINT { x: 120, y: 10 }), None);
        assert_eq!(button_at(&buttons, POINT { x: 10, y: 38 }), None);
        assert_eq!(union(&[(Button::Close, r(5, 5, 5, 9))]), None);
        assert_eq!(union(&[]), None);
    }
}
