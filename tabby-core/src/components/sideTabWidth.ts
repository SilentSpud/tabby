/** Bounds of a left/right tab bar's width, in CSS pixels */
export const SIDE_TAB_MIN_WIDTH = 120
export const SIDE_TAB_MAX_WIDTH = 600
/** The tab content keeps at least this much beside the tab bar, unless that would leave the bar under half */
export const SIDE_TAB_MIN_CONTENT_WIDTH = 120
/** Arrow key step on the resize handle; Shift moves by the large one */
export const SIDE_TAB_KEY_STEP = 10
export const SIDE_TAB_KEY_STEP_LARGE = 50

/** The widest the bar may be in a container `available` px wide; mirrors the `min()` in appRoot.component.scss */
export function maxSideTabWidth (available: number): number {
    const room = Math.max(available / 2, available - SIDE_TAB_MIN_CONTENT_WIDTH)
    return Math.max(SIDE_TAB_MIN_WIDTH, Math.min(SIDE_TAB_MAX_WIDTH, room))
}

export function clampSideTabWidth (width: number, available = Infinity): number {
    return Math.round(Math.min(maxSideTabWidth(available), Math.max(SIDE_TAB_MIN_WIDTH, width)))
}

/** A stored width, or null (the theme's default) when missing or out of bounds */
export function parseSideTabWidth (value: unknown): number|null {
    if (typeof value !== 'number' && typeof value !== 'string' || value === '') {
        return null
    }
    const width = Number(value)
    return Number.isFinite(width) && width >= SIDE_TAB_MIN_WIDTH && width <= SIDE_TAB_MAX_WIDTH ? width : null
}

/** The bar's new width after the pointer moved `delta` px; a right-hand bar grows as the pointer moves left */
export function dragSideTabWidth (startWidth: number, delta: number, location: string, available: number): number {
    return clampSideTabWidth(startWidth + (location === 'right' ? -delta : delta), available)
}

/** The width after a key press on the handle, or null for a key the handle does not handle */
export function keySideTabWidth (
    current: number,
    event: Pick<KeyboardEvent, 'key'|'shiftKey'>,
    location: string,
    available: number,
): number|null {
    const step = event.shiftKey ? SIDE_TAB_KEY_STEP_LARGE : SIDE_TAB_KEY_STEP
    switch (event.key) {
        case 'ArrowLeft':
            return dragSideTabWidth(current, -step, location, available)
        case 'ArrowRight':
            return dragSideTabWidth(current, step, location, available)
        case 'Home':
            return clampSideTabWidth(SIDE_TAB_MIN_WIDTH, available)
        case 'End':
            return clampSideTabWidth(SIDE_TAB_MAX_WIDTH, available)
        default:
            return null
    }
}
