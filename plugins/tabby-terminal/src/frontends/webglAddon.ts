import type { WebglAddon } from '@xterm/addon-webgl'

/**
 * `@xterm/addon-webgl` up to 0.19 never disposes WebglRenderer._cursorBlinkStateManager (it is not
 * registered for disposal), so its 600ms blink interval keeps a disposed renderer - and through
 * it the whole Terminal, its scrollback and the frontend - alive, waking the page forever.
 * Fixed upstream in addon-webgl 0.20 (xtermjs/xterm.js#5817); drop both helpers then.
 */

/**
 * Registers the renderer's blink timer with the renderer, as 0.20 does, so every path that
 * disposes it (xterm's own setRenderer() and dispose() included) stops the timer
 */
export function adoptCursorBlinkTimer (addon: WebglAddon): void {
    try {
        const renderer = (addon as any)._renderer
        const blink = renderer?._cursorBlinkStateManager
        if (blink && typeof renderer._register === 'function') {
            renderer._register(blink)
        }
    } catch { }
}

/** Disposes a WebGL addon without leaking its renderer's blink timer */
export function disposeWebglAddon (addon: WebglAddon|undefined): void {
    try {
        (addon as any)?._renderer?._cursorBlinkStateManager?.dispose()
    } catch { }
    addon?.dispose()
}
