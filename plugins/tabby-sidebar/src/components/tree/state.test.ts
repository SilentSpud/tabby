import { describe, expect, it } from 'vitest'
import { createRoot, createEffect, flush } from 'solid-js'
import { field, sameMap, sameSet } from './state'

describe('field', () => {
    it('reads back a write at once and notifies views on the next flush', () => {
        const count = field(0)
        const seen: number[] = []
        const dispose = createRoot(dispose => {
            createEffect(() => count(), value => {
                seen.push(value)
            })
            return dispose
        })
        flush()
        count.set(1)
        expect(count.peek()).toBe(1)
        expect(count()).toBe(1)
        flush()
        expect(seen).toEqual([0, 1])
        dispose()
    })

    it('does not notify when the value is equal', () => {
        const list = field([1], (a, b) => a.length === b.length)
        let runs = 0
        const dispose = createRoot(dispose => {
            createEffect(() => list(), () => {
                runs++
            })
            return dispose
        })
        flush()
        list.set([2])
        flush()
        expect(runs).toBe(1)
        expect(list.peek()).toEqual([1])
        dispose()
    })
})

describe('sameMap / sameSet', () => {
    it('compare entries', () => {
        expect(sameMap(new Map([[1, 'a']]), new Map([[1, 'a']]))).toBe(true)
        expect(sameMap(new Map([[1, 'a']]), new Map([[1, 'b']]))).toBe(false)
        expect(sameMap(new Map([[1, new Set([1])]]), new Map([[1, new Set([1])]]), sameSet)).toBe(true)
        expect(sameSet(new Set([1, 2]), new Set([2, 1]))).toBe(true)
        expect(sameSet(new Set([1]), new Set([1, 2]))).toBe(false)
    })
})
