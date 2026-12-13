import { onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { useTranslate } from '../ui'
import { SIDE_TAB_MAX_WIDTH, SIDE_TAB_MIN_WIDTH, dragSideTabWidth, keySideTabWidth } from './sideTabWidth'

export interface SideTabResizerProps {
    /** `left` or `right`: which way a drag grows the bar */
    location: string
    /** The width currently in force, null for the theme's default */
    width: number|null
    /** A width to show while dragging; null when the drag ends */
    onPreview: (width: number|null) => void
    /** A width to keep, or null to go back to the default */
    onCommit: (width: number|null) => void
}

/**
 * The handle on a left/right tab bar's inner edge. Rendered between the tab bar and
 * the tab content, so its previous sibling is the bar and its parent the space they share.
 */
export function SideTabResizer (props: SideTabResizerProps): JSX.Element {
    const t = useTranslate()
    let handle!: HTMLDivElement
    let drag: { pointerId: number, startX: number, startWidth: number, width: number }|null = null

    const barWidth = () => (handle.previousElementSibling as HTMLElement|null)?.getBoundingClientRect().width ?? SIDE_TAB_MIN_WIDTH
    const available = () => handle.parentElement?.clientWidth ?? Infinity

    const finish = (commit: boolean) => {
        const current = drag
        if (!current) {
            return
        }
        drag = null
        handle.parentElement?.classList.remove('tab-bar-resizing')
        if (handle.hasPointerCapture(current.pointerId)) {
            handle.releasePointerCapture(current.pointerId)
        }
        if (commit && current.width !== current.startWidth) {
            props.onCommit(current.width)
        }
        props.onPreview(null)
    }

    const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || !event.isPrimary) {
            return
        }
        handle.setPointerCapture(event.pointerId)
        // Start from what is drawn: a stored width may be capped by a narrow window
        const startWidth = Math.round(barWidth())
        drag = { pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth }
        handle.parentElement?.classList.add('tab-bar-resizing')
        event.preventDefault()
        event.stopPropagation()
    }

    const onPointerMove = (event: PointerEvent) => {
        if (!drag || drag.pointerId !== event.pointerId) {
            return
        }
        drag.width = dragSideTabWidth(drag.startWidth, event.clientX - drag.startX, props.location, available())
        props.onPreview(drag.width)
    }

    const onPointerEnd = (event: PointerEvent) => {
        if (drag?.pointerId === event.pointerId) {
            finish(true)
        }
    }

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && drag) {
            finish(false)
            return
        }
        const width = keySideTabWidth(Math.round(barWidth()), event, props.location, available())
        if (width === null) {
            return
        }
        event.preventDefault()
        props.onCommit(width)
    }

    const onBlur = () => finish(true)
    window.addEventListener('blur', onBlur)
    onCleanup(() => {
        window.removeEventListener('blur', onBlur)
        finish(true)
    })

    return <div
        ref={handle}
        class='tab-bar-resize-handle'
        role='separator'
        aria-orientation='vertical'
        aria-label={t('Resize tab bar')}
        aria-valuemin={SIDE_TAB_MIN_WIDTH}
        aria-valuemax={SIDE_TAB_MAX_WIDTH}
        aria-valuenow={props.width ?? undefined}
        tabindex={0}
        title={t('Drag to resize, double-click to reset')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
        onKeyDown={onKeyDown}
        onDblClick={() => props.onCommit(null)}
    />
}
