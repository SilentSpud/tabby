import type { IDisposable, Terminal } from '@xterm/xterm'

/** DEC private mode with which ConPTY asks for key events as `CSI Vk;Sc;Uc;Kd;Cs;Rc _` */
const WIN32_INPUT_MODE = 9001

const LEFT_CTRL_PRESSED = 0x08
const SHIFT_PRESSED = 0x10

/** Ctrl+letters whose control character ConPTY maps to another key: `VkKeyScanW('\n')` is Ctrl+Enter */
const AMBIGUOUS_CTRL_KEYS: Record<string, { vk: number, scanCode: number }> = {
    KeyH: { vk: 0x48, scanCode: 0x23 },
    KeyI: { vk: 0x49, scanCode: 0x17 },
    KeyJ: { vk: 0x4a, scanCode: 0x24 },
    KeyM: { vk: 0x4d, scanCode: 0x32 },
}

/**
 * Ctrl+H/I/J/M as a win32-input-mode key event, or null for any other key. As plain BS, TAB, LF
 * and CR, ConPTY turns them into Backspace, Tab, Ctrl+Enter and Enter, so a program that asked for
 * the kitty keyboard protocol gets e.g. `CSI 13;5u` for Ctrl+J (Eugeny/tabby#11912).
 */
export function win32KeySequence (event: Pick<KeyboardEvent, 'code'|'ctrlKey'|'shiftKey'|'altKey'|'metaKey'>, down: boolean): string|null {
    const key = AMBIGUOUS_CTRL_KEYS[event.code] as typeof AMBIGUOUS_CTRL_KEYS[string]|undefined
    // Ctrl may be up by the time the letter is released
    if (!key || down && (!event.ctrlKey || event.altKey || event.metaKey)) {
        return null
    }
    const state = (event.ctrlKey ? LEFT_CTRL_PRESSED : 0) | (event.shiftKey ? SHIFT_PRESSED : 0)
    return `\x1b[${key.vk};${key.scanCode};${key.vk - 0x40};${down ? 1 : 0};${state};1_`
}

/** Follows `CSI ? 9001 h/l` in the output; xterm itself ignores the mode */
export function trackWin32InputMode (xterm: Terminal, changed: (enabled: boolean) => void): IDisposable[] {
    const handler = (enabled: boolean) => (params: (number|number[])[]) => {
        if (params.includes(WIN32_INPUT_MODE)) {
            changed(enabled)
        }
        // Let xterm handle the other modes of the same sequence
        return false
    }
    return [
        xterm.parser.registerCsiHandler({ prefix: '?', final: 'h' }, handler(true)),
        xterm.parser.registerCsiHandler({ prefix: '?', final: 'l' }, handler(false)),
    ]
}
