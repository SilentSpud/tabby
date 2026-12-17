import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { Platform } from 'tabby-core'
import { installKeyboardHandling } from './xtermKeyboard'
import { trackWin32InputMode, win32KeySequence } from './win32InputMode'

function keyboard (win32InputMode: boolean) {
    let handler!: (event: KeyboardEvent) => boolean
    const xterm = { attachCustomKeyEventHandler: (h: typeof handler) => { handler = h } }
    const core = { _keyDown: () => true, _keyUp: () => undefined, updateCursorStyle: () => undefined }
    const sent: string[] = []
    installKeyboardHandling(xterm as any, core, {
        platform: () => Platform.Windows,
        hotkeys: { pushKeyEvent: () => undefined, matchActiveHotkey: () => null } as any,
        altArrowIsMeta: () => false,
        isAlternateScreenActive: () => false,
        win32InputMode: () => win32InputMode,
        input: data => sent.push(String.fromCharCode(...data)),
    })
    const press = (type: string, init: KeyboardEventInit) => handler(new KeyboardEvent(type, init))
    return { press, sent }
}

describe('win32-input-mode', () => {
    it('sends Ctrl+J as the J key, not as LF that ConPTY reads as Ctrl+Enter', () => {
        const { press, sent } = keyboard(true)
        expect(press('keydown', { code: 'KeyJ', key: 'j', keyCode: 74, ctrlKey: true })).toBe(false)
        expect(press('keyup', { code: 'KeyJ', key: 'j', keyCode: 74 })).toBe(false)
        expect(sent).toEqual(['\x1b[74;36;10;1;8;1_', '\x1b[74;36;10;0;0;1_'])
    })

    it('leaves keys alone when the mode is off or the key is unambiguous', () => {
        const off = keyboard(false)
        expect(off.press('keydown', { code: 'KeyJ', key: 'j', keyCode: 74, ctrlKey: true })).toBe(true)
        expect(off.press('keyup', { code: 'KeyJ', key: 'j', keyCode: 74 })).toBe(true)
        expect(off.sent).toEqual([])
        expect(win32KeySequence({ keyCode: 67, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }, true)).toBeNull()
        expect(win32KeySequence({ keyCode: 74, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }, true)).toBeNull()
        expect(win32KeySequence({ keyCode: 74, ctrlKey: true, shiftKey: false, altKey: true, metaKey: false }, true)).toBeNull()
        expect(win32KeySequence({ keyCode: 77, ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }, true)).toBe('\x1b[77;50;13;1;24;1_')
    })

    it('picks the key by layout, not by its QWERTY position', () => {
        const dvorak = keyboard(true)
        // Ctrl+D on Dvorak: the physical H key
        expect(dvorak.press('keydown', { code: 'KeyH', key: 'd', keyCode: 68, ctrlKey: true })).toBe(true)
        // Ctrl+M on AZERTY: the physical ; key
        expect(dvorak.press('keydown', { code: 'Semicolon', key: 'm', keyCode: 77, ctrlKey: true })).toBe(false)
        expect(dvorak.press('keyup', { code: 'Semicolon', key: 'm', keyCode: 77 })).toBe(false)
        expect(dvorak.sent).toEqual(['\x1b[77;50;13;1;8;1_', '\x1b[77;50;13;0;0;1_'])
    })

    it('follows ConPTY setting and resetting the mode', async () => {
        const xterm = new Terminal({ allowProposedApi: true })
        const states: boolean[] = []
        trackWin32InputMode(xterm, enabled => states.push(enabled))
        await new Promise<void>(resolve => xterm.write('\x1b[?9001h\x1b[?1004h\x1b[?2004h\x1b[?9001l', resolve))
        expect(states).toEqual([true, false])
        expect(xterm.modes.bracketedPasteMode).toBe(true)
        xterm.dispose()
    })
})
