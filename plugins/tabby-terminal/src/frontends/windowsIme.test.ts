import { describe, expect, it } from 'vitest'
import { Platform } from 'tabby-core'
import { installKeyboardHandling } from './xtermKeyboard'

function customKeyHandler (platform: Platform): { handler: (event: KeyboardEvent) => boolean, pushed: string[] } {
    let handler!: (event: KeyboardEvent) => boolean
    const pushed: string[] = []
    installKeyboardHandling({ attachCustomKeyEventHandler: (h: typeof handler) => { handler = h } } as any, {
        _keyDown: () => true,
        _keyUp: () => undefined,
        updateCursorStyle: () => undefined,
    }, {
        platform: () => platform,
        hotkeys: { pushKeyEvent: (name: string) => pushed.push(name), matchActiveHotkey: () => null } as any,
        altArrowIsMeta: () => false,
        isAlternateScreenActive: () => false,
        win32InputMode: () => false,
        input: () => undefined,
    })
    return { handler, pushed }
}

describe('Windows IME synthetic keydown (Eugeny/tabby#11916)', () => {
    const synthetic = () => new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 252, isComposing: true })

    it('keeps the keyCode 252 keydown away from xterm and the hotkeys mid-composition', () => {
        const { handler, pushed } = customKeyHandler(Platform.Windows)
        const event = synthetic()
        expect(event.keyCode).toBe(252)
        // false stops xterm before CompositionHelper.keydown, which would flush the preedit
        expect(handler(event)).toBe(false)
        expect(pushed).toEqual([])
    })

    it('passes the same key through outside a composition and on other platforms', () => {
        expect(customKeyHandler(Platform.Windows).handler(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 252 }))).toBe(true)
        expect(customKeyHandler(Platform.Linux).handler(synthetic())).toBe(true)
    })
})
