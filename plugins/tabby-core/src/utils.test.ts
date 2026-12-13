import { describe, expect, it } from 'vitest'
import { deepEqual } from './utils'

describe('deepEqual', () => {
    it('compares JSON-like data structurally', () => {
        const scheme = { name: 'X', foreground: '#fff', colors: ['#000', '#111'], nested: { a: [1, { b: null }] } }
        expect(deepEqual(scheme, structuredClone(scheme))).toBe(true)
        expect(deepEqual(scheme, { ...scheme, colors: ['#000', '#112'] })).toBe(false)
        expect(deepEqual(scheme, { ...scheme, extra: undefined })).toBe(false)
        expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false)
        expect(deepEqual([], {})).toBe(false)
        expect(deepEqual([1, 2], [2, 1])).toBe(false)
        expect(deepEqual(null, {})).toBe(false)
        expect(deepEqual({}, null)).toBe(false)
        expect(deepEqual([1], 1)).toBe(false)
    })

    it('compares leaves loosely, like deep-equal without `strict`', () => {
        expect(deepEqual(1, '1')).toBe(true)
        expect(deepEqual({ a: null }, { a: undefined })).toBe(true)
        expect(deepEqual(0, '')).toBe(true)
        expect(deepEqual('a', 'b')).toBe(false)
    })

    it('reads getters of enumerable properties (config proxies)', () => {
        const proxy = Object.defineProperty({}, 'name', { enumerable: true, get: () => 'X' })
        expect(deepEqual(proxy, { name: 'X' })).toBe(true)
        expect(deepEqual({ name: 'X' }, proxy)).toBe(true)
    })
})
