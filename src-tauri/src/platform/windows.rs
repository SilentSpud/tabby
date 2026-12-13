//! Windows parts of [`super`]: window opacity, the taskbar jump list and the AppUserModelID.
//!
//! This file depends only on the `windows` crate (no Tauri types), so it can be type-checked for
//! `x86_64-pc-windows-msvc` on another OS; see `docs/migration/notes/app-shell.md`.

use std::ffi::c_void;
use std::mem::ManuallyDrop;

use windows::core::{Interface, HSTRING};
use windows::Win32::Foundation::{COLORREF, HWND};
use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, SHStrDupW,
    SetCurrentProcessExplicitAppUserModelID, ShellLink,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, GWL_EXSTYLE, LWA_ALPHA, WS_EX_LAYERED,
};

/// Window opacity through a layered window (what Electron's `setOpacity` does on Windows).
/// At 1.0 the layered style is removed again.
///
/// # Safety
/// `hwnd` must be a live top-level window handle.
pub unsafe fn set_opacity(hwnd: *mut c_void, opacity: f64) -> windows::core::Result<()> {
    let hwnd = HWND(hwnd);
    let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    let layered = WS_EX_LAYERED.0 as isize;
    if opacity >= 1.0 {
        if style & layered != 0 {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style & !layered);
        }
        return Ok(());
    }
    if style & layered == 0 {
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | layered);
    }
    SetLayeredWindowAttributes(hwnd, COLORREF(0), (opacity.clamp(0.0, 1.0) * 255.0).round() as u8, LWA_ALPHA)
}

/// Release builds are GUI-subsystem programs, so `tabby --help` in a terminal prints nothing
/// unless it borrows the terminal's console. Output that is already redirected is left alone.
pub fn attach_parent_console() {
    use windows::Win32::System::Console::{AttachConsole, GetStdHandle, ATTACH_PARENT_PROCESS, STD_OUTPUT_HANDLE};
    // SAFETY: plain Win32 calls without pointers.
    unsafe {
        if GetStdHandle(STD_OUTPUT_HANDLE).is_ok_and(|h| !h.is_invalid() && !h.0.is_null()) {
            return;
        }
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

/// Set the process's AppUserModelID (Electron's `app.setAppUserModelId`). It must match the
/// ID the installer writes into Tabby's shortcuts (the bundle identifier), or windows that get a
/// taskbar button later split from the pinned icon and the jump list is saved under another ID.
/// Call it before any window or jump list exists.
pub fn set_app_user_model_id(id: &str) -> windows::core::Result<()> {
    // SAFETY: plain Win32 call with a wide string that outlives it.
    unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(id)) }
}

/// One jump list entry: runs `exe args`.
pub struct JumpItem<'a> {
    pub title: &'a str,
    pub args: &'a str,
}

/// Replace the taskbar jump list with custom categories of tasks that start `exe` with
/// arguments (Electron's `app.setJumpList`). A category the user removed from the jump list
/// is refused by Windows (`E_ACCESSDENIED`); it is skipped and reported in the result.
pub fn set_jump_list(exe: &str, categories: &[(&str, Vec<JumpItem<'_>>)]) -> windows::core::Result<Vec<String>> {
    let mut skipped = vec![];
    // SAFETY: plain COM calls on interfaces we created; COM is initialised on this thread first.
    unsafe {
        // S_FALSE / RPC_E_CHANGED_MODE when COM is already initialised: both fine.
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        let mut min_slots = 0u32;
        let _removed: IObjectArray = list.BeginList(&mut min_slots)?;
        let exe = HSTRING::from(exe);
        for (name, items) in categories {
            if items.is_empty() {
                continue;
            }
            let collection: IObjectCollection =
                CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
            for item in items {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                link.SetPath(&exe)?;
                link.SetArguments(&HSTRING::from(item.args))?;
                link.SetIconLocation(&exe, 0)?;
                let title = HSTRING::from(item.title);
                link.SetDescription(&title)?;
                let store: IPropertyStore = link.cast()?;
                // `PROPVARIANT`'s Drop runs PropVariantClear, which CoTaskMemFrees `pwszVal`: it
                // must own a CoTaskMem copy, never borrow `title` (that corrupted the heap).
                let value = PROPVARIANT {
                    Anonymous: PROPVARIANT_0 {
                        Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                            vt: VT_LPWSTR,
                            wReserved1: 0,
                            wReserved2: 0,
                            wReserved3: 0,
                            Anonymous: PROPVARIANT_0_0_0 { pwszVal: SHStrDupW(&title)? },
                        }),
                    },
                };
                store.SetValue(&PKEY_Title, &value)?;
                store.Commit()?;
                collection.AddObject(&link)?;
            }
            let array: IObjectArray = collection.cast()?;
            if list.AppendCategory(&HSTRING::from(*name), &array).is_err() {
                skipped.push(name.to_string());
            }
        }
        list.CommitList()?;
    }
    Ok(skipped)
}
