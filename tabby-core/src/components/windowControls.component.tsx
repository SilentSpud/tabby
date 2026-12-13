import { createEffect, createSignal, onSettled, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { useSubscription, useTranslate } from '../ui'
import { HostWindowService, type WindowButton, type WindowButtonRect, type WindowButtonState } from '../api/hostWindow'
import { AppService } from '../services/app.service'
import '../ui/elements'
import './windowControls.component.scss'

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
 * They are reported to the host ([[HostWindowService.setWindowButtons]]), which on Windows makes
 * them act like the system's own (snap layouts) and reports their hover and press state.
 */
export function WindowControls (props: { class?: string }): JSX.Element {
    const hostWindow = useService(HostWindowService)
    const app = useService(AppService)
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

    return <window-controls class={props.class} ref={element}>
        <button class={['btn btn-dark btn-minimize', states('minimize')]} data-window-button='minimize' title={t('Minimize')} onClick={() => hostWindow.minimize()}>
            <svg version='1.1' width='10' height='10'><path d='M 0,5 10,5 10,6 0,6 Z' /></svg>
        </button>
        <Show when={hostWindow.maximized} fallback={
            <button class={['btn btn-dark btn-maximize', states('maximize')]} data-window-button='maximize' title={t('Maximize')} onClick={() => hostWindow.toggleMaximize()}>
                <svg version='1.1' width='10' height='10'><path d='M 0,0 0,10 10,10 10,0 Z M 1,1 9,1 9,9 1,9 Z' /></svg>
            </button>
        }>
            <button class={['btn btn-dark btn-restore', states('maximize')]} data-window-button='maximize' title={t('Restore')} onClick={() => hostWindow.toggleMaximize()}>
                <svg version='1.1' width='10' height='10' viewBox='0 0 512 512'>
                    <path d='M464 0H144c-26.5 0-48 21.5-48 48v48H48c-26.5 0-48 21.5-48 48v320c0 26.5 21.5 48 48 48h320c26.5 0 48-21.5 48-48v-48h48c26.5 0 48-21.5 48-48V48c0-26.5-21.5-48-48-48zM32 144c0-8.8 7.2-16 16-16h320c8.8 0 16 7.2 16 16v320c0 8.8-7.2 16-16 16H48c-8.8 0-16-7.2-16-16v-80zm448 224c0 8.8-7.2 16-16 16h-48V144c0-26.5-21.5-48-48-48H128V48c0-8.8 7.2-16 16-16h320c8.8 0 16 7.2 16 16v320z' />
                </svg>
            </button>
        </Show>
        <button class={['btn btn-danger btn-close-window', states('close')]} data-window-button='close' title={t('Close')} onClick={() => app.closeWindow()}>
            <svg version='1.1' width='10' height='10'><path d='M 0,0 0,0.7 4.3,5 0,9.3 0,10 0.7,10 5,5.7 9.3,10 10,10 10,9.3 5.7,5 10,0.7 10,0 9.3,0 5,4.3 0.7,0 Z' /></svg>
        </button>
    </window-controls>
}
