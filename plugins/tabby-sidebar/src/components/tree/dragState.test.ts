import { afterEach, describe, expect, it, vi } from 'vitest'
import { DragHoverModel } from './dragState'
import { SelectionModel } from './selection'

const folder = (id: string, editable = true) => ({ id, name: id, editable }) as any
const profile = (id: string, group?: string) => ({ id, name: id, group }) as any

function setup (descendants: Record<string, string[]> = {}) {
    const selection = new SelectionModel()
    const model = new DragHoverModel(selection, (candidate, ancestor) => candidate === ancestor || (descendants[ancestor] ?? []).includes(candidate))
    return { selection, model }
}

/** A tree row as the view renders it, with its own rect */
function row (attribute: 'groupId'|'profileId', id: string, top: number): HTMLElement {
    const tree = document.createElement('div')
    tree.className = 'sidebar-plus-tree'
    const a = document.createElement('a')
    a.className = 'tree-item'
    a.dataset[attribute] = id
    a.getBoundingClientRect = () => ({ top, bottom: top + 20, left: 0, right: 200, height: 20, width: 200 }) as DOMRect
    tree.append(a)
    document.body.append(tree)
    return a
}

afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
})

describe('DragHoverModel', () => {
    it('nests a folder only into the lower half of an editable folder outside its own subtree', () => {
        const { model } = setup({ a: ['a-child'] })
        const target = row('groupId', 'b', 100)
        document.elementsFromPoint = vi.fn(() => [target])
        model.groupDragStarted(folder('a'))
        expect(model.tracking).toBe(true)
        model.pointerMoved(10, 105)
        expect(model.isNestTarget(folder('b'))).toBe(false)
        model.pointerMoved(10, 115)
        expect(model.isNestTarget(folder('b'))).toBe(true)
        expect(model.isNestTarget(folder('b', false))).toBe(false)
        model.hoveredGroupId.set('a-child')
        expect(model.isNestTarget(folder('a-child'))).toBe(false)
    })

    it('keeps what was hovered past the end of the drag, for the drop', () => {
        const { model } = setup()
        const target = row('groupId', 'b', 100)
        document.elementsFromPoint = vi.fn(() => [target])
        model.groupDragStarted(folder('a'))
        model.pointerMoved(10, 115)
        model.groupDragEnded()
        expect(model.tracking).toBe(false)
        expect(model.hoveredGroupId.peek()).toBe('b')
        model.groupDragStarted(folder('a'))
        expect(model.hoveredGroupId.peek()).toBeNull()
    })

    it('highlights a foreign profile list a profile entered, not its own', () => {
        const { model } = setup()
        model.profileDragStarted(profile('p', 'src'))
        model.listEntered(folder('src'))
        expect(model.isNestTarget(folder('src'))).toBe(false)
        model.listEntered(folder('dst'))
        expect(model.isNestTarget(folder('dst'))).toBe(true)
        model.listExited(folder('src'))
        expect(model.targetGroupId.peek()).toBe('dst')
        model.profileDragEnded()
        expect(model.isNestTarget(folder('dst'))).toBe(false)
    })

    it('folds the rest of a dragged selection away, and drops a selection the drag is outside of', () => {
        const { model, selection } = setup()
        const g = { id: 'g', profiles: [profile('a'), profile('b'), profile('c')] } as any
        selection.click(profile('a'), g, new MouseEvent('click'))
        selection.click(profile('b'), g, new MouseEvent('click', { ctrlKey: true }))
        model.profileDragStarted(profile('a'))
        expect(model.isHiddenWhileDragging(profile('b'))).toBe(true)
        expect(model.isHiddenWhileDragging(profile('a'))).toBe(false)
        model.profileDragEnded()
        model.profileDragStarted(profile('c'))
        expect(selection.active).toBe(false)
    })

    it('finds the profile row under the pointer, skipping the dragged one', () => {
        const { model } = setup()
        const dragged = row('profileId', 'p', 0)
        const under = row('profileId', 'q', 0)
        document.elementsFromPoint = vi.fn(() => [dragged, under])
        model.profileDragStarted(profile('p'))
        model.pointerMoved(10, 10)
        expect(model.hoveredProfileId.peek()).toBe('q')
    })
})
