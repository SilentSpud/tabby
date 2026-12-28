import { createEffect, onCleanup } from 'solid-js'
import { Placement, attachFloating } from './floating'

/** Options of `tooltip()` */
export interface TooltipOptions {
    placement?: Placement
    /** Delay before showing, ms. Default 750 (Tabby's NgbTooltipConfig.openDelay) */
    openDelay?: number
    closeDelay?: number
    /** Extra class on the tooltip element (ngbTooltip `tooltipClass`) */
    class?: string
    /** Parent for the tooltip element, default `document.body` (ngbTooltip `container: 'body'`) */
    container?: HTMLElement
}

/** Delays and placement used where `tooltip()` is given none */
export const tooltipDefaults: Required<Pick<TooltipOptions, 'openDelay' | 'closeDelay' | 'placement'>> = {
    openDelay: 750,
    closeDelay: 0,
    placement: 'top',
}

let nextId = 0

/**
 * Bootstrap tooltip as a ref factory (replaces `[ngbTooltip]`). Shows on
 * hover and keyboard focus, hides on leave, blur, click and Escape. An empty
 * or null text disables it. Pass a function for reactive text.
 *
 * ```tsx
 * <button ref={tooltip(() => t('Close tab'))}>...</button>
 * <button ref={[tooltip('Copy', { placement: 'bottom' }), autofocus]}>...</button>
 * ```
 */
export function tooltip (content: string | null | undefined | (() => string | null | undefined), options: TooltipOptions = {}): (el: HTMLElement) => void {
    const id = `tabby-tooltip-${++nextId}`
    let host: HTMLElement | undefined
    let tip: HTMLElement | undefined
    let inner: HTMLElement | undefined
    let text: string | null | undefined = typeof content === 'function' ? undefined : content
    let openTimer: ReturnType<typeof setTimeout> | undefined
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    let detachFloating: (() => void) | undefined

    const openDelay = options.openDelay ?? tooltipDefaults.openDelay
    const closeDelay = options.closeDelay ?? tooltipDefaults.closeDelay

    if (typeof content === 'function') {
        // setup phase (owned): follow reactive text
        createEffect(content, value => {
            text = value
            if (inner) {
                if (value) {
                    inner.textContent = value
                } else {
                    hide()
                }
            }
        })
    }

    const show = () => {
        clearTimeout(closeTimer)
        if (tip || !host || !text) {
            return
        }
        tip = document.createElement('div')
        tip.id = id
        tip.setAttribute('role', 'tooltip')
        tip.className = ['tooltip', 'show', 'tw:pointer-events-none tw:absolute tw:z-[2100] tw:max-w-[300px] tw:text-xs', options.class].filter(Boolean).join(' ')
        const arrowEl = document.createElement('div')
        arrowEl.className = 'tooltip-arrow tw:absolute tw:size-2 tw:rotate-45 tw:bg-black/90'
        inner = document.createElement('div')
        inner.className = 'tooltip-inner tw:relative tw:rounded-md tw:bg-black/90 tw:px-2 tw:py-1 tw:text-center tw:text-white'
        inner.textContent = text
        tip.append(arrowEl, inner)
        ;(options.container ?? document.body).appendChild(tip)
        host.setAttribute('aria-describedby', id)
        detachFloating = attachFloating(host, tip, {
            placement: options.placement ?? tooltipDefaults.placement,
            arrow: arrowEl,
        })
    }

    const hide = () => {
        clearTimeout(openTimer)
        detachFloating?.()
        detachFloating = undefined
        tip?.remove()
        tip = inner = undefined
        if (host?.getAttribute('aria-describedby') === id) {
            host.removeAttribute('aria-describedby')
        }
    }

    const scheduleShow = () => {
        clearTimeout(openTimer)
        clearTimeout(closeTimer)
        if (openDelay > 0) {
            openTimer = setTimeout(show, openDelay)
        } else {
            show()
        }
    }

    const scheduleHide = () => {
        clearTimeout(openTimer)
        if (closeDelay > 0) {
            closeTimer = setTimeout(hide, closeDelay)
        } else {
            hide()
        }
    }

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            hide()
        }
    }

    const onFocusIn = (event: FocusEvent) => {
        // keyboard focus only, as with :focus-visible
        let visible = true
        try {
            visible = (event.target as HTMLElement).matches(':focus-visible')
        } catch {
            // selector unsupported: treat every focus as visible
        }
        if (visible) {
            scheduleShow()
        }
    }

    onCleanup(() => {
        hide()
        clearTimeout(closeTimer)
        if (host) {
            host.removeEventListener('mouseenter', scheduleShow)
            host.removeEventListener('mouseleave', scheduleHide)
            host.removeEventListener('focusin', onFocusIn)
            host.removeEventListener('focusout', scheduleHide)
            host.removeEventListener('pointerdown', hide)
            host.removeEventListener('keydown', onKeyDown)
        }
    })

    // apply phase (unowned): DOM wiring only
    return el => {
        host = el
        el.addEventListener('mouseenter', scheduleShow)
        el.addEventListener('mouseleave', scheduleHide)
        el.addEventListener('focusin', onFocusIn)
        el.addEventListener('focusout', scheduleHide)
        el.addEventListener('pointerdown', hide)
        el.addEventListener('keydown', onKeyDown)
    }
}
