import { describe, expect, it, vi } from 'vitest'
import { adoptCursorBlinkTimer, disposeWebglAddon } from './webglAddon'

/** The shape of addon-webgl 0.19's WebglRenderer that the helpers reach into */
function fakeAddon () {
    const registered: { dispose (): void }[] = []
    const blink = { dispose: vi.fn() }
    const renderer = {
        _cursorBlinkStateManager: blink,
        _register<T extends { dispose (): void }> (d: T): T {
            registered.push(d)
            return d
        },
        // What xterm's setRenderer() and Terminal.dispose() end up calling
        dispose () {
            registered.forEach(d => d.dispose())
        },
    }
    const addon = { _renderer: renderer, dispose: vi.fn(() => renderer.dispose()) }
    return { addon: addon as any, renderer, blink }
}

describe('adoptCursorBlinkTimer', () => {
    it('stops the blink timer when xterm disposes the renderer itself', () => {
        const { addon, renderer, blink } = fakeAddon()
        adoptCursorBlinkTimer(addon)
        renderer.dispose()
        expect(blink.dispose).toHaveBeenCalled()
    })

    it('leaves an addon without a renderer alone', () => {
        expect(() => adoptCursorBlinkTimer({} as any)).not.toThrow()
    })
})

describe('disposeWebglAddon', () => {
    it('stops the blink timer and disposes the addon', () => {
        const { addon, blink } = fakeAddon()
        disposeWebglAddon(addon)
        expect(blink.dispose).toHaveBeenCalled()
        expect(addon.dispose).toHaveBeenCalled()
    })
})
