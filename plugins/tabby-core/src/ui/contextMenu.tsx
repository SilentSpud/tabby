import { render } from '@solidjs/web'
import { ContextMenuEntries, PointContextMenu, type ContextMenuEntry } from './solidui/context-menu'

let closeCurrent: (() => void)|null = null

/**
 * Shows a data-driven context menu at a point (the middle of the window by default) and returns
 * a function that closes it. What every platform's `popupContextMenu()` uses.
 */
export function showContextMenu (items: ContextMenuEntry[], at?: { x: number, y: number }): () => void {
    closeCurrent?.()
    const container = document.createElement('div')
    container.className = 'tabby-context-menu-host'
    document.body.append(container)
    let dispose: (() => void)|null = null
    const close = () => {
        if (closeCurrent !== close) {
            return
        }
        closeCurrent = null
        window.removeEventListener('blur', close)
        window.removeEventListener('resize', close)
        // not while Kobalte is still handling the event that closed the menu
        queueMicrotask(() => {
            dispose?.()
            dispose = null
            container.remove()
        })
    }
    closeCurrent = close
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    const position = at ?? { x: window.innerWidth / 2, y: window.innerHeight / 3 }
    dispose = render(() => <PointContextMenu x={position.x} y={position.y} onClose={close}>
        <ContextMenuEntries items={items} />
    </PointContextMenu>, container)
    return close
}

/** Closes the open context menu, if any */
export function closeContextMenu (): void {
    closeCurrent?.()
}
