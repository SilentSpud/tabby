import type { IDisposable, Terminal } from '@xterm/xterm'

/** DEC private mode with which ConPTY asks for key events as `CSI Vk;Sc;Uc;Kd;Cs;Rc _` */
const WIN32_INPUT_MODE = 9001

const LEFT_CTRL_PRESSED = 0x08
const SHIFT_PRESSED = 0x10

/**
 * Scan codes of the Ctrl+letters whose control character ConPTY maps to another key
 * (`VkKeyScanW('\n')` is Ctrl+Enter), by virtual key
 */
const AMBIGUOUS_CTRL_KEYS: Record<number, number> = {
    0x48: 0x23,
    0x49: 0x17,
    0x4a: 0x24,
    0x4d: 0x32,
}

/**
 * Ctrl+H/I/J/M as a win32-input-mode key event, or null for any other key. As plain BS, TAB, LF
 * and CR, ConPTY turns them into Backspace, Tab, Ctrl+Enter and Enter, so a program that asked for
 * the kitty keyboard protocol gets e.g. `CSI 13;5u` for Ctrl+J (Eugeny/tabby#11912).
 */
export function win32KeySequence (event: Pick<KeyboardEvent, 'keyCode'|'ctrlKey'|'shiftKey'|'altKey'|'metaKey'>, down: boolean): string|null {
    // keyCode follows the layout, where code is the QWERTY position: Dvorak's Ctrl+D is on KeyH
    const vk = event.keyCode
    const scanCode = AMBIGUOUS_CTRL_KEYS[vk] as number|undefined
    // Ctrl may be up by the time the letter is released
    if (scanCode === undefined || down && (!event.ctrlKey || event.altKey || event.metaKey)) {
        return null
    }
    const state = (event.ctrlKey ? LEFT_CTRL_PRESSED : 0) | (event.shiftKey ? SHIFT_PRESSED : 0)
    return `\x1b[${vk};${scanCode};${vk - 0x40};${down ? 1 : 0};${state};1_`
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
