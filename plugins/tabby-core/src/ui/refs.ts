import { createEffect, onCleanup } from 'solid-js'
import type { DirectoryUpload } from '../api/platform'

/**
 * Focuses the element once it is in the document (replaces the `autofocus`
 * directive). Use as `ref={autofocus}`, or `ref={autofocus({ select: true })}`
 * to also select an input's text, or `autofocus({ caretAtEnd: true })` to put
 * the caret after an input's or textarea's text (to add to it).
 */
export function autofocus (el: HTMLElement): void
export function autofocus (options: AutofocusOptions): (el: HTMLElement) => void
export function autofocus (arg: HTMLElement | AutofocusOptions): any {
    if (arg instanceof HTMLElement) {
        focusLater(arg, {})
        return
    }
    return (el: HTMLElement) => {
        if (arg.when && !arg.when()) {
            return
        }
        focusLater(el, arg)
    }
}

/** Options of `autofocus()` */
export interface AutofocusOptions {
    /** Select an input's text */
    select?: boolean
    /** Move the caret to the end of an input's or textarea's text */
    caretAtEnd?: boolean
    /** Only focus when this returns true at ref time */
    when?: () => boolean
}

function focusLater (el: HTMLElement, options: AutofocusOptions, attempt = 0) {
    // Lets a modal's initial focus pick this element instead of its first tabbable one
    el.dataset.autofocus = ''
    // Refs run before the element is attached (the original directive used
    // setTimeout too); content in portals and dialogs may attach a bit later.
    setTimeout(() => {
        if (!el.isConnected) {
            if (attempt < 20) {
                focusLater(el, options, attempt + 1)
            }
            return
        }
        el.focus()
        if (options.select && el instanceof HTMLInputElement) {
            el.select()
        }
        if (options.caretAtEnd && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
            el.setSelectionRange(el.value.length, el.value.length)
        }
    })
}

/**
 * Shows typeahead suggestions on focus by replaying an `input` event
 * (replaces the `alwaysVisibleTypeahead` directive). With `<Typeahead>`,
 * prefer its `openOnFocus` prop.
 */
export function alwaysVisibleTypeahead (el: HTMLElement): void {
    el.addEventListener('focus', event => {
        event.stopPropagation()
        setTimeout(() => {
            event.target?.dispatchEvent(new Event('input', { bubbles: true }))
        })
    })
}

/**
 * Sets `innerHTML` and opens links through `openExternal` instead of
 * navigating (replaces the `[fastHtmlBind]` directive). Only updates the DOM
 * when the HTML string changes.
 *
 * ```tsx
 * const platform = inject(PlatformService)
 * <div ref={fastHtmlBind(() => props.html, url => platform.openExternal(url))} />
 * ```
 */
export function fastHtmlBind (html: () => string | null | undefined, openExternal: (url: string) => void): (el: HTMLElement) => void {
    let target: HTMLElement | undefined
    let last: string | null | undefined
    const apply = (value: string | null | undefined) => {
        if (!target || value === last) {
            return
        }
        last = value
        target.innerHTML = value ?? ''
    }
    createEffect(html, apply)
    const onClick = (event: MouseEvent) => {
        const link = (event.target as Element | null)?.closest?.('a')
        if (link && target?.contains(link)) {
            event.preventDefault()
            openExternal(link.href)
        }
    }
    onCleanup(() => target?.removeEventListener('click', onClick))
    return el => {
        target = el
        el.addEventListener('click', onClick)
        apply(html())
    }
}

/**
 * File drop target with the "drop here" overlay (replaces the `dropZone`
 * directive and its `(transfer)` output). `startUpload` converts the drop
 * event, normally `platform.startUploadFromDragEvent(event, true)`.
 *
 * ```tsx
 * <div class='position-relative' ref={dropZone({
 *     startUpload: e => platform.startUploadFromDragEvent(e, true),
 *     onTransfer: upload => this.uploadFiles(upload),
 * })} />
 * ```
 */
export function dropZone (options: {
    startUpload: (event: DragEvent) => Promise<DirectoryUpload>
    onTransfer: (upload: DirectoryUpload) => void
}): (el: HTMLElement) => void {
    let hint: HTMLElement | undefined
    let host: HTMLElement | undefined
    const removeHint = () => {
        const element = hint
        hint = undefined
        element?.classList.remove('visible')
        setTimeout(() => element?.remove(), 500)
    }
    const onDragOver = (event: DragEvent) => {
        event.preventDefault()
        if (!hint && host) {
            hint = document.createElement('div')
            hint.className = 'drop-zone-hint'
            hint.innerHTML = '<i class="nf nf-fa-upload"></i>'
            host.appendChild(hint)
            const shown = hint
            setTimeout(() => shown.classList.add('visible'))
        }
    }
    const onDrop = async (event: DragEvent) => {
        event.preventDefault()
        removeHint()
        options.onTransfer(await options.startUpload(event))
    }
    onCleanup(() => {
        host?.removeEventListener('dragover', onDragOver)
        host?.removeEventListener('drop', onDrop)
        host?.removeEventListener('dragleave', removeHint)
        hint?.remove()
    })
    return el => {
        host = el
        el.addEventListener('dragover', onDragOver)
        el.addEventListener('drop', onDrop)
        el.addEventListener('dragleave', removeHint)
    }
}

/**
 * Calls `onScrolled` when a scroll container nears its end (replaces
 * ngx-infinite-scroll). `distance` follows ngx-infinite-scroll: 2 means "fire
 * when the remaining scrollable height is under 20% of the container height".
 * Apply it to the element that scrolls.
 *
 * ```tsx
 * <div class='list' ref={infiniteScroll(() => loadMore(), { distance: 2 })}>...</div>
 * ```
 */
export function infiniteScroll (onScrolled: () => void, options: { distance?: number, throttle?: number, disabled?: () => boolean, horizontal?: boolean } = {}): (el: HTMLElement) => void {
    const distance = options.distance ?? 2
    const throttle = options.throttle ?? 150
    let container: HTMLElement | undefined
    let lastFired = 0
    let pending: ReturnType<typeof setTimeout> | undefined

    const check = () => {
        if (!container || options.disabled?.()) {
            return
        }
        const size = options.horizontal ? container.clientWidth : container.clientHeight
        const total = options.horizontal ? container.scrollWidth : container.scrollHeight
        const position = options.horizontal ? container.scrollLeft : container.scrollTop
        const remaining = total - position - size
        if (remaining <= size * distance / 10) {
            onScrolled()
        }
    }

    const onScroll = () => {
        const now = Date.now()
        if (now - lastFired >= throttle) {
            lastFired = now
            check()
        } else {
            clearTimeout(pending)
            pending = setTimeout(() => {
                lastFired = Date.now()
                check()
            }, throttle - (now - lastFired))
        }
    }

    onCleanup(() => {
        clearTimeout(pending)
        container?.removeEventListener('scroll', onScroll)
    })

    return el => {
        container = el
        el.addEventListener('scroll', onScroll, { passive: true })
    }
}

/** Native listener with options, for what `onX` props cannot express (capture, passive, once) */
export function listen<K extends keyof HTMLElementEventMap> (type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): (el: HTMLElement) => void {
    let target: HTMLElement | undefined
    onCleanup(() => target?.removeEventListener(type, handler as EventListener, options))
    return el => {
        target = el
        el.addEventListener(type, handler as EventListener, options)
    }
}
