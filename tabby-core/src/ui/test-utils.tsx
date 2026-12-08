import { flush } from 'solid-js'
import { render } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { Injector, InjectorProvider, Provider } from '../di'

export interface Mounted {
    container: HTMLElement
    injector: Injector
    dispose: () => void
}

/**
 * Renders `ui` under an `<InjectorProvider>` with a fresh root injector, for
 * component tests:
 *
 * ```tsx
 * const { container, injector, dispose } = mount(() => <MyComponent />, [providers])
 * ```
 */
export function mount (ui: () => JSX.Element, providers: Provider[] = [], injector = Injector.create({ providers })): Mounted {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const disposeRender = render(() => <InjectorProvider value={injector}>{ui()}</InjectorProvider>, container)
    flush()
    return {
        container,
        injector,
        dispose: () => {
            disposeRender()
            container.remove()
            injector.destroy()
        },
    }
}

/** Waits for microtasks and timers queued so far, then flushes Solid */
export async function settle (ms = 0): Promise<void> {
    // Commit pending writes first so that timers started by the resulting
    // render (autofocus, tooltips, presence) run inside the wait
    flush()
    await new Promise(resolve => setTimeout(resolve, ms))
    flush()
}

/** Presses and releases a key (keyboard primitives track keyup too) */
export function keydown (target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
    target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...init }))
}
