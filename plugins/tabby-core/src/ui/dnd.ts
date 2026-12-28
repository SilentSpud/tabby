import { Accessor, createSignal, onCleanup } from 'solid-js'

/**
 * Pointer-events drag and drop, replacing `@angular/cdk/drag-drop` (`cdkDrag`,
 * `cdkDropList`, `cdkDropListConnectedTo`, Tabby's `cdkAutoDropGroup`):
 *
 * - `dropList(options)`: ref factory for a container. Sortable lists reorder
 *   their `draggable` children (tab bar, sidebar groups); `sortable: false`
 *   makes a plain drop zone (split pane drop targets).
 * - `draggable(options)`: ref factory for an item.
 * - Lists with the same `group` exchange items (cdkAutoDropGroup /
 *   connectedTo). A list without a group only accepts its own items.
 *
 * Event order follows the CDK: `onDragStart`, then `onEnter`/`onExit` while
 * moving, then the draggable's `onDragEnd` and finally the list's `onDrop`.
 * A drop outside any list is reported to the source list with
 * `isPointerOverContainer: false` and the original index.
 *
 * During a drag the source element has the class `dnd-placeholder`, the
 * floating copy `dnd-preview`, the hovered list `dnd-over` (or `overClass`),
 * `<body>` `dnd-dragging`; items make room through CSS transforms.
 */

export type Orientation = 'horizontal' | 'vertical'

/** A drop list as seen in drag events: its element and its `data` */
export interface DropListRef<L = unknown> {
    readonly element: HTMLElement
    readonly data: L
}

/** What a list's `onDrop` receives */
export interface DropEvent<T = unknown, L = unknown> {
    item: T
    previousIndex: number
    currentIndex: number
    /** List the item came from; null for draggables outside any list */
    previousList: DropListRef<L> | null
    list: DropListRef<L>
    isPointerOverContainer: boolean
    /** Released outside the window (the tab bar detaches tabs into other windows) */
    isPointerOutsideWindow?: boolean
}

/** Options of `dropList()` */
export interface DropListOptions<T = any, L = unknown> {
    /** Lists with the same group exchange items */
    group?: string | (() => string | undefined)
    /** Direction items are laid out in, default `vertical` */
    orientation?: Orientation | (() => Orientation)
    /** Value exposed as `event.list.data` (cdkDropListData) */
    data?: L | (() => L)
    /** `false`: a drop zone; nothing moves and the index is always 0. Default true */
    sortable?: boolean
    /** While true the list accepts nothing */
    disabled?: () => boolean
    /** Accept or refuse an item (cdkDropListEnterPredicate) */
    enterPredicate?: (item: T, from: DropListRef | null) => boolean
    /** Runs after a drop; the list does not reorder your data itself (see `moveItemInArray`) */
    onDrop?: (event: DropEvent<T, L>) => void
    /** Runs when a dragged item the list accepts moves over it */
    onEnter?: (item: T) => void
    /** Runs when that item moves off the list */
    onExit?: (item: T) => void
    /** Class while an acceptable item is over the list, default `dnd-over` */
    overClass?: string
}

/** Options of `draggable()` */
export interface DraggableOptions<T> {
    /** The dragged item; a function is read when the drag starts */
    data: T | (() => T)
    /** While true a press does not start a drag */
    disabled?: () => boolean
    /** CSS selector of the drag handle inside the element (cdkDragHandle) */
    handle?: string
    /** Extra class on the preview (cdkDragPreviewClass) */
    previewClass?: string
    /** Custom preview element (*cdkDragPreview); default is a clone */
    preview?: (element: HTMLElement, data: T) => HTMLElement
    /** Group of a draggable that is not inside a list (e.g. a pane label dropped on drop zones) */
    group?: string
    /** Pixels the pointer must travel before a drag starts, default 5 */
    threshold?: number
    /** Runs once the pointer has travelled past `threshold` */
    onDragStart?: (data: T) => void
    /** `dropped` is false when released outside any list or cancelled with Escape */
    onDragEnd?: (data: T, dropped: boolean) => void
}

/** The drag in progress: the item, its group and the list it left */
export interface DragState {
    data: unknown
    group: string | null
    source: DropListRef | null
}

const [dragStateSignal, setDragState] = createSignal<DragState | null>(null, { ownedWrite: true })

/** The drag in progress, if any; reactive (show drop zones while dragging) */
export const dragState: Accessor<DragState | null> = dragStateSignal

interface ListRecord {
    element: HTMLElement
    options: DropListOptions
    ref: DropListRef
}

interface DraggableRecord {
    element: HTMLElement
    options: DraggableOptions<any>
}

const lists = new Set<ListRecord>()
const listByElement = new WeakMap<HTMLElement, ListRecord>()
const draggableByElement = new WeakMap<HTMLElement, DraggableRecord>()

const value = <V>(x: V | (() => V)): V => typeof x === 'function' ? (x as () => V)() : x
const groupOf = (list: ListRecord): string | undefined => list.options.group === undefined ? undefined : value(list.options.group)
const orientationOf = (list: ListRecord): Orientation => value(list.options.orientation ?? 'vertical')

function closestList (element: HTMLElement): ListRecord | null {
    for (let node = element.parentElement; node; node = node.parentElement) {
        const list = listByElement.get(node)
        if (list) {
            return list
        }
    }
    return null
}

/** Draggable children of a list, in DOM order (nested lists excluded) */
function itemsOf (list: ListRecord): HTMLElement[] {
    return [...list.element.querySelectorAll<HTMLElement>('[data-dnd-item]')].filter(x => closestList(x) === list)
}

/** Ref factory that makes a container a drop list; call it in a component body so it unregisters on cleanup */
export function dropList<T = any, L = unknown> (options: DropListOptions<T, L>): (el: HTMLElement) => void {
    let record: ListRecord | undefined
    onCleanup(() => {
        if (record) {
            lists.delete(record)
            listByElement.delete(record.element)
        }
    })
    return element => {
        record = {
            element,
            options: options as DropListOptions,
            ref: {
                element,
                get data () {
                    return options.data === undefined ? undefined as L : value(options.data)
                },
            },
        }
        element.setAttribute('data-dnd-list', '')
        lists.add(record)
        listByElement.set(element, record)
    }
}

/** Presses an inner draggable took: the event still bubbles to the outer ones (a folder around a profile) */
const claimedPresses = new WeakSet<Event>()

/** Ref factory that makes an element draggable; call it in a component body so it cleans up */
export function draggable<T> (options: DraggableOptions<T>): (el: HTMLElement) => void {
    let element: HTMLElement | undefined
    const onPointerDown = (event: PointerEvent) => {
        if (!element || event.button !== 0 || claimedPresses.has(event) || options.disabled?.() || dragStateSignal()) {
            return
        }
        if (options.handle) {
            const handle = element.querySelector(options.handle)
            if (!handle?.contains(event.target as Node)) {
                return
            }
        }
        claimedPresses.add(event)
        startPending(element, options, event)
    }
    onCleanup(() => {
        element?.removeEventListener('pointerdown', onPointerDown)
        if (element) {
            draggableByElement.delete(element)
        }
    })
    return el => {
        element = el
        el.setAttribute('data-dnd-item', '')
        draggableByElement.set(el, { element: el, options })
        el.addEventListener('pointerdown', onPointerDown)
    }
}

// --- drag session ----------------------------------------------------------

interface Session {
    element: HTMLElement
    options: DraggableOptions<any>
    data: unknown
    source: ListRecord | null
    sourceIndex: number
    group: string | null
    startX: number
    startY: number
    rect: DOMRect
    preview?: HTMLElement
    started: boolean
    target: ListRecord | null
    targetIndex: number
    shifted: Set<HTMLElement>
    lastX: number
    lastY: number
}

let session: Session | null = null

function startPending (element: HTMLElement, options: DraggableOptions<any>, event: PointerEvent) {
    session = {
        element,
        options,
        data: undefined,
        source: null,
        sourceIndex: -1,
        group: null,
        startX: event.clientX,
        startY: event.clientY,
        rect: element.getBoundingClientRect(),
        started: false,
        target: null,
        targetIndex: -1,
        shifted: new Set(),
        lastX: event.clientX,
        lastY: event.clientY,
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown, true)
}

function onPointerMove (event: PointerEvent) {
    const s = session
    if (!s) {
        return
    }
    if (!s.started) {
        const threshold = s.options.threshold ?? 5
        if (Math.abs(event.clientX - s.startX) < threshold && Math.abs(event.clientY - s.startY) < threshold) {
            return
        }
        begin(s)
    }
    event.preventDefault()
    if (s.preview) {
        s.preview.style.transform = `translate(${event.clientX - s.startX}px, ${event.clientY - s.startY}px)`
    }
    update(s, event.clientX, event.clientY)
}

function begin (s: Session) {
    s.started = true
    s.data = value(s.options.data)
    s.source = closestList(s.element)
    s.sourceIndex = s.source ? itemsOf(s.source).indexOf(s.element) : -1
    s.group = (s.source ? groupOf(s.source) : s.options.group) ?? null

    const preview = s.options.preview?.(s.element, s.data) ?? s.element.cloneNode(true) as HTMLElement
    preview.classList.add('dnd-preview')
    if (s.options.previewClass) {
        preview.classList.add(...s.options.previewClass.split(/\s+/).filter(Boolean))
    }
    preview.removeAttribute('data-dnd-item')
    Object.assign(preview.style, {
        position: 'fixed',
        left: `${s.rect.left}px`,
        top: `${s.rect.top}px`,
        width: `${s.rect.width}px`,
        height: `${s.rect.height}px`,
        margin: '0',
        pointerEvents: 'none',
        zIndex: '2000',
    })
    document.body.appendChild(preview)
    s.preview = preview

    s.element.classList.add('dnd-placeholder')
    document.body.classList.add('dnd-dragging')
    setDragState({ data: s.data, group: s.group, source: s.source?.ref ?? null })
    s.options.onDragStart?.(s.data)
}

function accepts (list: ListRecord, s: Session): boolean {
    if (list.options.disabled?.()) {
        return false
    }
    const group = groupOf(list)
    const connected = list === s.source || group !== undefined && group === s.group
    return connected && (list.options.enterPredicate?.(s.data, s.source?.ref ?? null) ?? true)
}

function findTarget (s: Session, x: number, y: number): ListRecord | null {
    let best: ListRecord | null = null
    let bestArea = Infinity
    for (const list of lists) {
        if (!list.element.isConnected || !accepts(list, s)) {
            continue
        }
        const r = list.element.getBoundingClientRect()
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
            const area = r.width * r.height
            if (area <= bestArea) {
                best = list
                bestArea = area
            }
        }
    }
    return best
}

function update (s: Session, x: number, y: number) {
    s.lastX = x
    s.lastY = y
    const target = findTarget(s, x, y)
    if (target !== s.target) {
        if (s.target) {
            s.target.element.classList.remove(s.target.options.overClass ?? 'dnd-over')
            s.target.options.onExit?.(s.data)
        }
        s.target = target
        if (target) {
            target.element.classList.add(target.options.overClass ?? 'dnd-over')
            target.options.onEnter?.(s.data)
        }
    }
    s.targetIndex = target ? insertionIndex(target, s, x, y) : -1
    applyShifts(s)
}

function insertionIndex (list: ListRecord, s: Session, x: number, y: number): number {
    if (list.options.sortable === false) {
        return 0
    }
    const horizontal = orientationOf(list) === 'horizontal'
    const pointer = horizontal ? x : y
    const items = itemsOf(list).filter(item => item !== s.element)
    let index = 0
    for (const item of items) {
        const r = item.getBoundingClientRect()
        const center = horizontal ? r.left + r.width / 2 : r.top + r.height / 2
        if (pointer > center) {
            index++
        }
    }
    return index
}

function setShift (s: Session, item: HTMLElement, offset: number, horizontal: boolean) {
    if (offset === 0) {
        if (s.shifted.delete(item)) {
            item.style.transform = ''
        }
        return
    }
    item.style.transform = horizontal ? `translateX(${offset}px)` : `translateY(${offset}px)`
    s.shifted.add(item)
}

function applyShifts (s: Session) {
    const touched = new Set<HTMLElement>()
    const shiftList = (list: ListRecord, compute: (k: number) => number) => {
        if (list.options.sortable === false) {
            return
        }
        const horizontal = orientationOf(list) === 'horizontal'
        const size = horizontal ? s.rect.width : s.rect.height
        itemsOf(list).filter(item => item !== s.element).forEach((item, k) => {
            const direction = compute(k)
            setShift(s, item, direction * size, horizontal)
            touched.add(item)
        })
    }
    const t = s.targetIndex
    if (s.target && s.target === s.source) {
        const from = s.sourceIndex
        shiftList(s.source, k => k >= t && k < from ? 1 : k < t && k >= from ? -1 : 0)
    } else {
        if (s.source) {
            shiftList(s.source, k => k >= s.sourceIndex ? -1 : 0)
        }
        if (s.target) {
            shiftList(s.target, k => k >= t ? 1 : 0)
        }
    }
    for (const item of [...s.shifted]) {
        if (!touched.has(item)) {
            setShift(s, item, 0, true)
        }
    }
}

function finish (s: Session, dropped: boolean) {
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    session = null
    if (!s.started) {
        return
    }

    for (const item of s.shifted) {
        item.style.transform = ''
    }
    s.preview?.remove()
    s.element.classList.remove('dnd-placeholder')
    document.body.classList.remove('dnd-dragging')
    s.target?.element.classList.remove(s.target.options.overClass ?? 'dnd-over')
    setDragState(null)

    // the click that ends a drag must not activate the item
    const swallowClick = (event: MouseEvent) => {
        event.stopPropagation()
        event.preventDefault()
    }
    window.addEventListener('click', swallowClick, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallowClick, { capture: true }))

    const target = dropped ? s.target : null
    s.options.onDragEnd?.(s.data, !!target)
    if (!dropped) {
        return
    }
    if (target) {
        target.options.onDrop?.({
            item: s.data,
            previousIndex: s.sourceIndex,
            currentIndex: s.targetIndex,
            previousList: s.source?.ref ?? null,
            list: target.ref,
            isPointerOverContainer: true,
        })
    } else if (s.source) {
        s.source.options.onDrop?.({
            item: s.data,
            previousIndex: s.sourceIndex,
            currentIndex: s.sourceIndex,
            previousList: s.source.ref,
            list: s.source.ref,
            isPointerOverContainer: false,
            isPointerOutsideWindow: s.lastX < 0 || s.lastY < 0 || s.lastX >= window.innerWidth || s.lastY >= window.innerHeight,
        })
    }
}

function onPointerUp (event: PointerEvent) {
    const s = session
    if (s?.started) {
        update(s, event.clientX, event.clientY)
    }
    if (s) {
        finish(s, true)
    }
}

function onPointerCancel () {
    if (session) {
        finish(session, false)
    }
}

function onKeyDown (event: KeyboardEvent) {
    if (event.key === 'Escape' && session?.started) {
        event.preventDefault()
        event.stopPropagation()
        finish(session, false)
    }
}

// --- array helpers (same as @angular/cdk/drag-drop) -------------------------

/** Moves an item inside an array (mutates; works on store drafts) */
export function moveItemInArray<T> (array: T[], fromIndex: number, toIndex: number): void {
    const from = clamp(fromIndex, array.length - 1)
    const to = clamp(toIndex, array.length - 1)
    if (from === to) {
        return
    }
    const [item] = array.splice(from, 1)
    array.splice(to, 0, item)
}

/** Moves an item from one array to another (mutates both) */
export function transferArrayItem<T> (from: T[], to: T[], fromIndex: number, toIndex: number): void {
    const source = clamp(fromIndex, from.length - 1)
    const target = clamp(toIndex, to.length)
    if (from.length) {
        to.splice(target, 0, from.splice(source, 1)[0])
    }
}

/** Copies an item into another array (mutates the target) */
export function copyArrayItem<T> (from: T[], to: T[], fromIndex: number, toIndex: number): void {
    const target = clamp(toIndex, to.length)
    if (from.length) {
        to.splice(target, 0, from[fromIndex])
    }
}

function clamp (value: number, max: number): number {
    return Math.max(0, Math.min(max, value))
}
