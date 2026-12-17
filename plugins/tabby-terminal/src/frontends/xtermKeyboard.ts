import type { Terminal } from '@xterm/xterm'
import { HotkeysService, Platform, binaryStringToBytes } from 'tabby-core'
import { isWindowsIMESyntheticKeyDown } from './windowsIme'
import { win32KeySequence } from './win32InputMode'

// Fcitx5 applies Chinese punctuation during the browser's default text-input
// processing. If xterm handles these keys on keydown, it calls preventDefault()
// before Fcitx5 can emit the converted keypress/input event.
const LINUX_IME_TEXT_KEY_CODES = new Set([
    'Backquote',
    'Backslash',
    'BracketLeft',
    'BracketRight',
    'Comma',
    'Period',
    'Quote',
    'Semicolon',
    'Slash',
])

function isIMETextKey (event: KeyboardEvent): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey) {
        return false
    }
    return LINUX_IME_TEXT_KEY_CODES.has(event.code) || event.code === 'Space' && event.shiftKey
}

export interface XtermKeyboardHost {
    platform (): Platform
    hotkeys: HotkeysService
    altArrowIsMeta (): boolean
    isAlternateScreenActive (): boolean
    /** The program (ConPTY) asked for key events in win32-input-mode */
    win32InputMode (): boolean
    input (data: Uint8Array): void
}

/** Routes xterm's key events through the hotkeys and works around IME and platform quirks */
export function installKeyboardHandling (xterm: Terminal, core: any, host: XtermKeyboardHost): void {
    // xterm.js#6054 does this in _keyDown itself. Keep the workaround at
    // that boundary so Shift cannot overwrite a previous keydown's state.
    const oldKeyDown = core._keyDown.bind(core)
    core._keyDown = (event: KeyboardEvent) => {
        if (host.platform() !== Platform.Windows || event.key !== 'Shift' && event.keyCode !== 16) {
            return oldKeyDown(event)
        }

        // Sogou can commit preedit text when Shift switches to English.
        // Preserve the existing value so Shift itself does not arm
        // xterm's input fallback guard.
        const keyDownSeen = core._keyDownSeen
        const result = oldKeyDown(event)
        core._keyDownSeen = keyDownSeen
        return result
    }

    const keyboardEventHandler = (name: string, event: KeyboardEvent) => {
        if (host.isAlternateScreenActive()) {
            let modifiers = 0
            modifiers += event.ctrlKey ? 1 : 0
            modifiers += event.altKey ? 1 : 0
            modifiers += event.shiftKey ? 1 : 0
            modifiers += event.metaKey ? 1 : 0
            if (event.key.startsWith('Arrow') && modifiers === 1) {
                return true
            }
        }

        // Ctrl-/
        if (event.type === 'keydown' && event.key === '/' && event.ctrlKey) {
            host.input(binaryStringToBytes('\u001f'))
            return false
        }

        // Ctrl-@
        if (event.type === 'keydown' && event.key === '@' && event.ctrlKey) {
            host.input(binaryStringToBytes('\u0000'))
            return false
        }

        host.hotkeys.pushKeyEvent(name, event)

        let ret = true
        if (host.hotkeys.matchActiveHotkey(true) !== null) {
            event.stopPropagation()
            event.preventDefault()
            ret = false
        }
        return ret
    }

    // Keys whose keydown went out as a win32 key event, so their keyup does too
    const win32KeysDown = new Set<string>()

    xterm.attachCustomKeyEventHandler((event: KeyboardEvent) => {
        if (isWindowsIMESyntheticKeyDown(host.platform() === Platform.Windows, event)) {
            // Not a real keystroke: keep it away from the hotkeys and from xterm's
            // CompositionHelper, which would flush the preedit (Eugeny/tabby#11916)
            return false
        }
        if (host.platform() !== Platform.Web) {
            if (
                event.getModifierState('Meta') && event.key.toLowerCase() === 'v' ||
                event.key === 'Insert' && event.shiftKey
            ) {
                event.preventDefault()
                return false
            }
        }
        if (event.getModifierState('Meta') && event.key.startsWith('Arrow')) {
            return false
        }

        // xterm calls this handler for keypress and keyup too, so pass the real
        // event type - labelling them all as keydown makes the hotkey service
        // match the same keystroke several times.
        const handled = keyboardEventHandler(event.type, event)
        if (!handled) {
            // a hotkey claimed the event and already cancelled it
            return false
        }

        if (event.type === 'keydown' && host.win32InputMode() || event.type === 'keyup' && win32KeysDown.delete(event.code)) {
            const seq = win32KeySequence(event, event.type === 'keydown')
            if (seq) {
                if (event.type === 'keydown') {
                    win32KeysDown.add(event.code)
                }
                event.preventDefault()
                host.input(binaryStringToBytes(seq))
                return false
            }
        }

        // xterm 6 sends Alt+Left/Right as ESC[1;3D/C, which shells don't bind by default.
        // Keep xterm 5's word-jump sequences unless the user wants the Meta-modified arrows.
        if (
            !host.altArrowIsMeta() &&
            event.type === 'keydown' && event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey &&
            (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        ) {
            const left = event.key === 'ArrowLeft'
            const seq = host.platform() === Platform.macOS ? left ? '\x1bb' : '\x1bf' : left ? '\x1b[1;5D' : '\x1b[1;5C'
            host.input(binaryStringToBytes(seq))
            return false
        }

        if (event.type === 'keydown' && host.platform() === Platform.Linux && isIMETextKey(event)) {
            // Returning false keeps xterm from sending/cancelling keydown.
            // The resulting keypress/input event contains either the IME
            // commit string or the original character when IME is inactive.
            return false
        }

        return handled
    })

    const oldKeyUp = core._keyUp.bind(core)
    core._keyUp = (e: KeyboardEvent) => {
        core.updateCursorStyle(e)
        if (keyboardEventHandler('keyup', e)) {
            oldKeyUp(e)
        }
    }
}
