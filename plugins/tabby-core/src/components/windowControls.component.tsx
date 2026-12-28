import { createEffect, createSignal, onSettled, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { useSubscription, useTranslate } from '../ui'
import { HostWindowService, type WindowButton, type WindowButtonRect, type WindowButtonState } from '../api/hostWindow'
import { HostAppService, Platform } from '../api/hostApp'
import { AppService } from '../services/app.service'
import '../ui/elements'
import './windowControls.component.css'

/** Whether the app runs inside a Tauri webview (where `data-tauri-drag-region` works) */
export function inTauri (): boolean {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/**
 * Double click handler that toggles maximization, for elements of a
 * frameless window. Tauri's drag-region script already maximizes on a double
 * click of an element that carries `data-tauri-drag-region` itself, so those
 * are skipped there; interactive children are skipped too.
 */
export function maximizeOnDoubleClick (hostWindow: HostWindowService): (event: MouseEvent) => void {
    return event => {
        const target = event.target as HTMLElement | null
        if (target?.closest?.('button, a, input, select, textarea, tab-header')) {
            return
        }
        if (inTauri() && target?.hasAttribute?.('data-tauri-drag-region')) {
            return
        }
        hostWindow.toggleMaximize()
    }
}

/**
 * Port of `<window-controls>`: minimize, maximize/restore and close buttons
 * of the frameless window (Windows and Linux; macOS keeps its traffic lights).
 * They are reported to the host ({@link HostWindowService.setWindowButtons}), which on Windows makes
 * them act like the system's own (snap layouts) and reports their hover and press state.
 */
export function WindowControls (props: { class?: string }): JSX.Element {
    const hostWindow = useService(HostWindowService)
    const app = useService(AppService)
    const hostApp = useService(HostAppService)
    const t = useTranslate()
    const [state, setState] = createSignal<WindowButtonState>({ hovered: null, pressed: null })
    useSubscription(hostWindow.windowButtonState$, setState)
    const states = (button: WindowButton) => ({ hover: state().hovered === button, pressed: state().pressed === button })

    const owner = {}
    let element: HTMLElement|undefined
    const report = () => {
        const buttons: WindowButtonRect[] = []
        for (const button of element?.querySelectorAll<HTMLElement>('button[data-window-button]') ?? []) {
            const rect = button.getBoundingClientRect()
            const ratio = window.devicePixelRatio
            buttons.push({
                button: button.dataset.windowButton as WindowButton,
                x: rect.left * ratio,
                y: rect.top * ratio,
                width: rect.width * ratio,
                height: rect.height * ratio,
            })
        }
        hostWindow.setWindowButtons(owner, buttons)
    }
    onSettled(() => {
        // The buttons sit at the window's edge: they move with its size, the layout and the DPI
        // jsdom has none
        const observer = 'ResizeObserver' in window ? new ResizeObserver(report) : null
        observer?.observe(document.documentElement)
        if (element) {
            observer?.observe(element)
        }
        window.addEventListener('resize', report)
        report()
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', report)
            hostWindow.setWindowButtons(owner, [])
        }
    })
    // The maximize button turns into restore and back
    createEffect(() => hostWindow.maximized, () => {
        queueMicrotask(report)
    })

    // Windows draws its caption buttons from this font, hinted to whole device pixels at any scale;
    // the filled 1px paths these replace landed between pixels at 125% and 150% and blurred unevenly
    const segoe = hostApp.platform === Platform.Windows
    const icon = (glyph: string, shape: JSX.Element) => segoe
        ? <span class='caption-glyph' aria-hidden='true'>{glyph}</span>
        : <svg viewBox='0 0 10 10' width='10' height='10' aria-hidden='true'>{shape}</svg>

    return <window-controls class={props.class} ref={element}>
        <button class={['btn-minimize', states('minimize')]} data-window-button='minimize' title={t('Minimize')} onClick={() => hostWindow.minimize()}>
            {icon('\uE921', <path d='M0 5.5h10' />)}
        </button>
        <Show when={hostWindow.maximized} fallback={
            <button class={['btn-maximize', states('maximize')]} data-window-button='maximize' title={t('Maximize')} onClick={() => hostWindow.toggleMaximize()}>
                {icon('\uE922', <rect x='0.5' y='0.5' width='9' height='9' />)}
            </button>
        }>
            <button class={['btn-restore', states('maximize')]} data-window-button='maximize' title={t('Restore')} onClick={() => hostWindow.toggleMaximize()}>
                {icon('\uE923', <><rect x='0.5' y='2.5' width='7' height='7' /><path d='M2.5 2.5v-2h7v7h-2' /></>)}
            </button>
        </Show>
        <button class={['btn-close-window', states('close')]} data-window-button='close' title={t('Close')} onClick={() => app.closeWindow()}>
            {icon('\uE8BB', <path d='M0.5 0.5l9 9M9.5 0.5l-9 9' />)}
        </button>
    </window-controls>
}
