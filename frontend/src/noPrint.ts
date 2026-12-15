/**
 * Tabby never prints: a print of the webview is a print of the app's UI. The native side
 * (src-tauri/src/windows.rs) closes the webviews' own routes; this covers the page, and is all
 * Tabby Web has. The print CSS is in styles/global.css.
 */

/** Ctrl/Cmd+P, Shift or not (Chrome's system-dialog print), by character or, on a non-Latin layout, by position */
export function isPrintShortcut (event: KeyboardEvent): boolean {
    // AltGr arrives as Ctrl+Alt on Windows and types characters, which a prevented keydown would lose
    if (!(event.metaKey || event.ctrlKey && !event.altKey)) {
        return false
    }
    const key = event.key.toLowerCase()
    return key === 'p' || event.code === 'KeyP' && !/^[a-z]$/.test(key)
}

/**
 * Stubs out `print()` and cancels the print shortcuts' default action. The event still
 * propagates: Ctrl+P is a shell's previous-history key, and xterm and HotkeysService
 * (Ctrl+Shift+P opens the command palette) don't look at `defaultPrevented`.
 */
export function disablePrinting (win: Window = window): () => void {
    const print: Window['print'] = Reflect.get(win, 'print')
    win.print = () => undefined
    const guard = (event: KeyboardEvent) => {
        if (isPrintShortcut(event)) {
            event.preventDefault()
        }
    }
    win.addEventListener('keydown', guard, { capture: true })
    return () => {
        win.removeEventListener('keydown', guard, { capture: true })
        win.print = print
    }
}
