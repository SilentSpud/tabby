import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'

export type Button = 'minimize' | 'maximize' | 'close'

/** The button under the mouse, and the one held down */
export interface State {
    hovered: Button | null
    pressed: Button | null
}

export const STATE_EVENT = 'caption-buttons://state'

/**
 * Makes the page's window buttons act like Windows' own (snap layouts over maximize). Keeps the
 * plugin told where they are, and sets `data-hover` / `data-pressed` on them, since on Windows
 * their mouse input never reaches the page (style `:hover` too, for other platforms). Their
 * `click` handlers still run for the keyboard, and everywhere but Windows. Resolves to a function
 * that undoes it.
 */
export async function attachCaptionButtons (buttons: Partial<Record<Button, HTMLElement>>): Promise<() => void> {
    const report = () => {
        const ratio = window.devicePixelRatio
        const rects = Object.entries(buttons).flatMap(([button, element]) => {
            if (!element) {
                return []
            }
            const r = element.getBoundingClientRect()
            return [{
                button,
                x: Math.round(r.left * ratio),
                y: Math.round(r.top * ratio),
                width: Math.round(r.width * ratio),
                height: Math.round(r.height * ratio),
            }]
        })
        invoke('plugin:caption-buttons|set_buttons', { buttons: rects }).catch(() => null)
    }
    const observer = new ResizeObserver(report)
    observer.observe(document.documentElement)
    for (const element of Object.values(buttons)) {
        if (element) {
            observer.observe(element)
        }
    }
    window.addEventListener('resize', report)
    report()

    const unlisten = await getCurrentWebview().listen<State>(STATE_EVENT, ({ payload }) => {
        for (const [button, element] of Object.entries(buttons)) {
            element?.toggleAttribute('data-hover', payload.hovered === button)
            element?.toggleAttribute('data-pressed', payload.pressed === button)
        }
    })
    return () => {
        unlisten()
        observer.disconnect()
        window.removeEventListener('resize', report)
        invoke('plugin:caption-buttons|set_buttons', { buttons: [] }).catch(() => null)
    }
}
