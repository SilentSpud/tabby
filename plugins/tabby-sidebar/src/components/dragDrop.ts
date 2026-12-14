import type { DropEvent, DropListRef } from 'tabby-core'

/**
 * The parts of the Angular CDK's drop event (`CdkDragDrop`) the tree's drop handlers read,
 * so that `onGroupDrop()`/`onProfileDrop()` keep their CDK-era logic over
 * tabby-core's `dropList`/`draggable` (which report a `DropEvent`).
 */
export interface CdkDropContainer<T> {
    /** The list element's `id`: `groups-root`, `groups-<id>`, `profiles-<id>` */
    readonly id: string
    readonly data: T
}

export interface CdkDragDrop<T> {
    previousContainer: CdkDropContainer<T>
    container: CdkDropContainer<T>
    previousIndex: number
    currentIndex: number
    item: { data: unknown }
    isPointerOverContainer: boolean
}

/**
 * One container object per list element, so that the handlers' identity test
 * `event.previousContainer === event.container` means "same list", as it
 * did with CDK.
 */
const containers = new WeakMap<HTMLElement, CdkDropContainer<any>>()

function containerOf<T> (ref: DropListRef<T>): CdkDropContainer<T> {
    let container = containers.get(ref.element)
    if (!container) {
        container = {
            get id () {
                return ref.element.id
            },
            get data () {
                return ref.data
            },
        }
        containers.set(ref.element, container)
    }
    return container
}

export function toCdkDragDrop<T> (event: DropEvent<unknown, T>): CdkDragDrop<T> {
    const container = containerOf(event.list)
    return {
        previousContainer: event.previousList ? containerOf(event.previousList) : container,
        container,
        previousIndex: event.previousIndex,
        currentIndex: event.currentIndex,
        item: { data: event.item },
        isPointerOverContainer: event.isPointerOverContainer,
    }
}

/**
 * A drag preview built by hand (`*cdkDragPreview` was a template): the
 * item's icon, its name and an optional `+n` count, in a container with
 * the given class.
 */
export function dragPreview (className: string, icon: string|null|undefined, color: string|null|undefined, name: string, count?: number): HTMLElement {
    const root = document.createElement('div')
    root.className = className
    const iconBox = document.createElement('span')
    iconBox.className = 'profile-icon'
    if (icon?.startsWith('<')) {
        // Same trust as the row itself, which renders this markup too
        iconBox.innerHTML = icon
    } else {
        const i = document.createElement('i')
        i.className = `icon nf-fw ${icon ?? ''}`
        if (color) {
            i.style.color = color
        }
        iconBox.appendChild(i)
    }
    root.appendChild(iconBox)
    const label = document.createElement('span')
    label.className = 'tw:ms-2'
    label.textContent = name
    root.appendChild(label)
    if (count) {
        const badge = document.createElement('span')
        badge.className = 'drag-count'
        badge.textContent = `+${count}`
        root.appendChild(badge)
    }
    return root
}
