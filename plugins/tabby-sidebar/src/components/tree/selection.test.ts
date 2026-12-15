import { afterEach, describe, expect, it, vi } from 'vitest'
import { SELECTION_NOTICE_MS, SelectionModel } from './selection'

const group = { id: 'g', name: 'G', profiles: ['a', 'b', 'c', 'd'].map(id => ({ id, name: id })) } as any
const other = { id: 'h', name: 'H', profiles: [{ id: 'x', name: 'x' }] } as any
const p = (id: string) => ({ id }) as any
const click = (init: MouseEventInit = {}) => new MouseEvent('click', init)
const ids = (model: SelectionModel) => [...model.ids.peek()].sort()

afterEach(() => {
    vi.useRealTimers()
})

describe('SelectionModel', () => {
    it('selects one row on a plain click, and clears it on a second one', () => {
        const model = new SelectionModel()
        model.click(p('a'), group, click())
        model.click(p('b'), group, click())
        expect(ids(model)).toEqual(['b'])
        model.click(p('b'), group, click())
        expect(model.active).toBe(false)
    })

    it('toggles with Ctrl and extends with Shift from the same anchor', () => {
        const model = new SelectionModel()
        model.click(p('b'), group, click())
        model.click(p('d'), group, click({ ctrlKey: true }))
        expect(ids(model)).toEqual(['b', 'd'])
        model.click(p('a'), group, click({ shiftKey: true }))
        expect(ids(model)).toEqual(['a', 'b', 'c', 'd'])
    })

    it('degrades a Shift+click in another container to a toggle', () => {
        const model = new SelectionModel()
        model.click(p('a'), group, click())
        model.click(p('x'), other, click({ shiftKey: true }))
        expect(ids(model)).toEqual(['a', 'x'])
    })

    it('shows a notice for a while', () => {
        vi.useFakeTimers()
        const model = new SelectionModel()
        model.showNotice('Moved')
        expect(model.notice.peek()).toBe('Moved')
        vi.advanceTimersByTime(SELECTION_NOTICE_MS)
        expect(model.notice.peek()).toBeNull()
    })
})
