import { afterEach, describe, expect, it, vi } from 'vitest'
import { For, Show, createStore, flush } from 'solid-js'
import { DropEvent, dragState, draggable, dropList, moveItemInArray, transferArrayItem } from './dnd'
import { Mounted, keydown, mount } from './test-utils'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

/** Lays out the children of `container` as 100px wide cells starting at x0 (jsdom has no layout) */
function layout (container: Element, x0: number, y0 = 0, horizontal = true) {
    container.getBoundingClientRect = () => new DOMRect(x0, y0, horizontal ? 300 : 100, horizontal ? 30 : 90)
    ;[...container.querySelectorAll<HTMLElement>('[data-dnd-item]')].forEach((el, i) => {
        el.getBoundingClientRect = () => horizontal ? new DOMRect(x0 + i * 100, y0, 100, 30) : new DOMRect(x0, y0 + i * 30, 100, 30)
    })
}

function pointer (type: string, target: EventTarget, x: number, y: number) {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: 'mouse' }))
}

function drag (from: HTMLElement, path: [number, number][]) {
    const [sx, sy] = path[0]
    pointer('pointerdown', from, sx, sy)
    for (const [x, y] of path.slice(1)) {
        pointer('pointermove', window, x, y)
    }
    flush()
}

function drop (x: number, y: number) {
    pointer('pointerup', window, x, y)
    flush()
}

describe('array helpers', () => {
    it('moveItemInArray / transferArrayItem behave like the CDK', () => {
        const a = [1, 2, 3, 4]
        moveItemInArray(a, 0, 2)
        expect(a).toEqual([2, 3, 1, 4])
        moveItemInArray(a, 3, 0)
        expect(a).toEqual([4, 2, 3, 1])
        moveItemInArray(a, 1, 99)
        expect(a).toEqual([4, 3, 1, 2])
        const b: (number | string)[] = ['x']
        transferArrayItem(a, b, 0, 1)
        expect(a).toEqual([3, 1, 2])
        expect(b).toEqual(['x', 4])
    })
})

describe('sortable list', () => {
    function setupTabs () {
        const [state, setState] = createStore({ tabs: ['a', 'b', 'c'] })
        const events: string[] = []
        const onDrop = vi.fn((event: DropEvent<string>) => {
            events.push('drop')
            setState(s => {
                moveItemInArray(s.tabs, event.previousIndex, event.currentIndex)
            })
        })
        mounted = mount(() => <div class='tabs' ref={dropList({ orientation: 'horizontal', group: 'app-tabs', onDrop })}>
            <For each={state.tabs}>
                {tab => <div class='tab' ref={draggable({
                    data: tab,
                    onDragStart: () => events.push(`start ${tab}`),
                    onDragEnd: (_, dropped) => events.push(`end ${tab} ${dropped}`),
                })}>{tab}</div>}
            </For>
        </div>)
        const list = document.querySelector<HTMLElement>('.tabs')!
        layout(list, 0)
        const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('.tab')].find(x => x.textContent === name)!
        return { state, events, onDrop, list, tab }
    }

    it('reorders with the pointer and reports CDK-style events', () => {
        const { state, events, onDrop, list, tab } = setupTabs()
        drag(tab('a'), [[50, 10], [52, 10], [180, 10], [260, 10]])

        expect(dragState()?.data).toBe('a')
        expect(document.body).toHaveClass('dnd-dragging')
        expect(tab('a')).toHaveClass('dnd-placeholder')
        expect(document.querySelector('.dnd-preview')).toBeInTheDocument()
        expect(list).toHaveClass('dnd-over')
        // b and c slide left to make room at the end
        expect(tab('b').style.transform).toBe('translateX(-100px)')
        expect(tab('c').style.transform).toBe('translateX(-100px)')

        drop(260, 10)
        flush()
        expect(events).toEqual(['start a', 'end a true', 'drop'])
        expect(onDrop.mock.calls[0][0]).toMatchObject({ item: 'a', previousIndex: 0, currentIndex: 2, isPointerOverContainer: true })
        expect(onDrop.mock.calls[0][0].list.element).toBe(list)
        expect(state.tabs).toEqual(['b', 'c', 'a'])
        expect(dragState()).toBeNull()
        expect(document.querySelector('.dnd-preview')).toBeNull()
        expect(document.body).not.toHaveClass('dnd-dragging')
        expect(list).not.toHaveClass('dnd-over')
        expect([...document.querySelectorAll<HTMLElement>('.tab')].map(x => x.style.transform)).toEqual(['', '', ''])
    })

    it('needs the movement threshold; a plain click is not a drag', () => {
        const { events, tab } = setupTabs()
        drag(tab('b'), [[150, 10], [152, 11]])
        drop(152, 11)
        expect(events).toEqual([])
    })

    it('reports a drop outside any list to the source list', () => {
        const { onDrop, tab } = setupTabs()
        drag(tab('c'), [[250, 10], [250, 200]])
        drop(250, 200)
        expect(onDrop.mock.calls[0][0]).toMatchObject({ item: 'c', previousIndex: 2, currentIndex: 2, isPointerOverContainer: false, isPointerOutsideWindow: false })
    })

    it('tells when the drop was outside the window (detaching a tab)', () => {
        const { onDrop, tab } = setupTabs()
        drag(tab('c'), [[250, 10], [250, -40]])
        drop(250, -40)
        expect(onDrop.mock.calls[0][0]).toMatchObject({ item: 'c', isPointerOverContainer: false, isPointerOutsideWindow: true })
    })

    it('Escape cancels the drag', () => {
        const { events, onDrop, tab } = setupTabs()
        drag(tab('a'), [[50, 10], [200, 10]])
        keydown(window, 'Escape')
        drop(200, 10)
        expect(events).toEqual(['start a', 'end a false'])
        expect(onDrop).not.toHaveBeenCalled()
        expect(dragState()).toBeNull()
    })

    it('respects disabled draggables and handles', () => {
        mounted = mount(() => <div ref={dropList({})}>
            <div class='locked' ref={draggable({ data: 1, disabled: () => true })}>locked</div>
            <div class='handled' ref={draggable({ data: 2, handle: '.grip' })}><span class='grip'>::</span><span class='body'>body</span></div>
        </div>)
        layout(mounted.container.firstElementChild!, 0, 0, false)
        drag(document.querySelector<HTMLElement>('.locked')!, [[10, 10], [10, 60]])
        expect(dragState()).toBeNull()
        drop(10, 60)
        drag(document.querySelector<HTMLElement>('.handled .body')!, [[10, 40], [10, 80]])
        expect(dragState()).toBeNull()
        drop(10, 80)
        drag(document.querySelector<HTMLElement>('.handled .grip')!, [[10, 40], [10, 80]])
        expect(dragState()?.data).toBe(2)
        drop(10, 80)
    })
})

describe('connected lists and drop zones', () => {
    it('moves items between lists of the same group (cdkDropListConnectedTo)', () => {
        const [state, setState] = createStore({ groups: { work: ['ssh-1', 'ssh-2'], home: ['local'] } as Record<string, string[]> })
        const enter = vi.fn()
        const onDrop = (event: DropEvent<string, string>) => {
            setState(s => {
                const from = s.groups[event.previousList!.data]
                const to = s.groups[event.list.data]
                if (from === to) {
                    moveItemInArray(to, event.previousIndex, event.currentIndex)
                } else {
                    transferArrayItem(from, to, event.previousIndex, event.currentIndex)
                }
            })
        }
        mounted = mount(() => <>
            <For each={['work', 'home']}>
                {name => <div class={`group-${name}`} ref={dropList({ group: 'profiles', data: name, onDrop, onEnter: () => enter(name) })}>
                    <For each={state.groups[name]}>
                        {profile => <div class='profile' ref={draggable({ data: profile })}>{profile}</div>}
                    </For>
                </div>}
            </For>
            <div class='other-group' ref={dropList({ group: 'other', onDrop: () => { throw new Error('must not receive') } })} />
        </>)
        layout(document.querySelector('.group-work')!, 0, 0, false)
        layout(document.querySelector('.group-home')!, 0, 100, false)
        document.querySelector<HTMLElement>('.other-group')!.getBoundingClientRect = () => new DOMRect(0, 200, 100, 100)

        const ssh1 = [...document.querySelectorAll<HTMLElement>('.profile')].find(x => x.textContent === 'ssh-1')!
        drag(ssh1, [[10, 10], [10, 30], [10, 135]])
        expect(enter).toHaveBeenLastCalledWith('home')
        drop(10, 135)
        flush()
        expect(state.groups.work).toEqual(['ssh-2'])
        expect(state.groups.home).toEqual(['local', 'ssh-1'])

        // a list in another group does not accept the item
        const local = [...document.querySelectorAll<HTMLElement>('.profile')].find(x => x.textContent === 'local')!
        local.getBoundingClientRect = () => new DOMRect(0, 100, 100, 30)
        drag(local, [[10, 110], [10, 130], [10, 250]])
        drop(10, 250)
        flush()
        expect(state.groups.home).toEqual(['local', 'ssh-1'])
    })

    it('drags the innermost draggable, not the one around it', () => {
        const dragged: string[] = []
        mounted = mount(() =>
            <div class='folder' ref={draggable({ data: 'folder', onDragStart: () => dragged.push('folder') })}>
                <div class='profile' ref={draggable({ data: 'profile', onDragStart: () => dragged.push('profile') })}>profile</div>
            </div>,
        )
        drag(document.querySelector<HTMLElement>('.profile')!, [[10, 10], [10, 40]])
        expect(dragged).toEqual(['profile'])
        expect(dragState()?.data).toBe('profile')
        drop(10, 40)
    })

    it('drop zones (sortable: false) receive a draggable from outside any list via its group', () => {
        const dropped = vi.fn()
        mounted = mount(() => <>
            <div class='label' ref={draggable({ data: 'tab-1', group: 'app-tabs' })}>Tab 1</div>
            <Show when={dragState()}>
                <div class='zone' ref={dropList({ group: 'app-tabs', sortable: false, onDrop: e => dropped(e.item, e.currentIndex, e.previousList) })} />
            </Show>
        </>)
        const label = document.querySelector<HTMLElement>('.label')!
        label.getBoundingClientRect = () => new DOMRect(0, 0, 50, 20)
        drag(label, [[5, 5], [5, 40]])
        flush()
        const zone = document.querySelector<HTMLElement>('.zone')!
        expect(zone).toBeInTheDocument()
        zone.getBoundingClientRect = () => new DOMRect(0, 100, 200, 200)
        pointer('pointermove', window, 50, 150)
        expect(zone).toHaveClass('dnd-over')
        drop(50, 150)
        expect(dropped).toHaveBeenCalledWith('tab-1', 0, null)
        flush()
        expect(document.querySelector('.zone')).toBeNull()
    })
})
