import { describe, expect, it } from 'vitest'
import type { DropListRef } from 'tabby-core'
import { dragPreview, toCdkDragDrop } from './dragDrop'

function list<T> (id: string, data: T): DropListRef<T> {
    const element = document.createElement('div')
    element.id = id
    return { element, data }
}

describe('toCdkDragDrop', () => {
    it('maps indices, item and containers of a move between two lists', () => {
        const from = list('profiles-a', ['x', 'y'])
        const to = list('profiles-b', ['z'])
        const event = toCdkDragDrop({ item: 'y', previousIndex: 1, currentIndex: 0, previousList: from, list: to, isPointerOverContainer: true })
        expect(event.previousIndex).toBe(1)
        expect(event.currentIndex).toBe(0)
        expect(event.item.data).toBe('y')
        expect(event.isPointerOverContainer).toBe(true)
        expect(event.previousContainer.id).toBe('profiles-a')
        expect(event.previousContainer.data).toEqual(['x', 'y'])
        expect(event.container.id).toBe('profiles-b')
        expect(event.container.data).toEqual(['z'])
        expect(event.previousContainer).not.toBe(event.container)
    })

    it('a reorder within one list has identical containers, stable across drops', () => {
        const same = list('groups-root', [1, 2, 3])
        const first = toCdkDragDrop({ item: 1, previousIndex: 0, currentIndex: 2, previousList: same, list: same, isPointerOverContainer: true })
        expect(first.previousContainer).toBe(first.container)
        const second = toCdkDragDrop({ item: 2, previousIndex: 1, currentIndex: 0, previousList: same, list: same, isPointerOverContainer: false })
        expect(second.container).toBe(first.container)
    })

    it('a draggable from outside any list counts as the target list', () => {
        const target = list('profiles-g', [])
        const event = toCdkDragDrop({ item: 'x', previousIndex: 0, currentIndex: 0, previousList: null, list: target, isPointerOverContainer: true })
        expect(event.previousContainer).toBe(event.container)
    })

    it('containers read the list data live', () => {
        const ref = { element: document.createElement('div'), data: ['a'] }
        const event = toCdkDragDrop({ item: 'a', previousIndex: 0, currentIndex: 0, previousList: ref, list: ref, isPointerOverContainer: true })
        ref.data = ['a', 'b']
        expect(event.container.data).toEqual(['a', 'b'])
    })
})

describe('dragPreview', () => {
    it('renders icon, name and the extra count', () => {
        const el = dragPreview('profile-drag-preview', 'nf nf-fa-server', '#f00', 'web-1', 2)
        expect(el.className).toBe('profile-drag-preview')
        expect(el.querySelector('i')!.className).toContain('nf-fa-server')
        expect(el.textContent).toContain('web-1')
        expect(el.querySelector('.drag-count')!.textContent).toBe('+2')
    })

    it('takes SVG markup as is and leaves the count out when there is none', () => {
        const el = dragPreview('group-drag-preview', '<svg class="s"></svg>', null, 'Prod')
        expect(el.querySelector('svg.s')).toBeTruthy()
        expect(el.querySelector('.drag-count')).toBeNull()
    })
})
