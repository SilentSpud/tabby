import { Placement, arrow, autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'

export type { Placement }

/** Options of `attachFloating()` */
export interface FloatingOptions {
    placement?: Placement
    /** Distance from the reference in px */
    offset?: number
    arrow?: HTMLElement | null
    /** Make the floating element as wide as the reference (typeahead popups) */
    matchWidth?: boolean
}

/**
 * Keeps `floating` positioned next to `reference` (fixed strategy) until the
 * returned function is called. Sets `data-popper-placement` so Bootstrap's
 * `.bs-tooltip-auto` arrow styles apply.
 */
export function attachFloating (reference: Element, floating: HTMLElement, options: FloatingOptions = {}): () => void {
    floating.style.position = 'fixed'
    floating.style.top = '0'
    floating.style.left = '0'
    const update = () => {
        void computePosition(reference, floating, {
            strategy: 'fixed',
            placement: options.placement ?? 'top',
            middleware: [
                offset(options.offset ?? 6),
                flip(),
                shift({ padding: 4 }),
                ...options.arrow ? [arrow({ element: options.arrow })] : [],
            ],
        }).then(({ x, y, placement, middlewareData }) => {
            floating.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
            floating.setAttribute('data-popper-placement', placement)
            if (options.matchWidth) {
                floating.style.minWidth = `${reference.getBoundingClientRect().width}px`
            }
            if (options.arrow && middlewareData.arrow) {
                const { x: ax, y: ay } = middlewareData.arrow
                options.arrow.style.position = 'absolute'
                options.arrow.style.left = ax !== undefined ? `${ax}px` : ''
                options.arrow.style.top = ay !== undefined ? `${ay}px` : ''
            }
        })
    }
    return autoUpdate(reference, floating, update)
}
