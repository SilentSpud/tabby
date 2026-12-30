import { describe, expect, it } from 'vitest'
import vectors from '../../../web/crates/core/tests/fixtures/setting-changes.json'
import { ChangeError, applyChanges, deepEqual, diffSettings, mergeRemote, type Change } from './syncDiff'

describe('applyChanges', () => {
    // The sync server runs the same vectors (`setting_changes.rs`)
    for (const v of vectors as { name: string, doc: any, changes: Change[], result?: any, error?: number }[]) {
        it(v.name, () => {
            if (v.error !== undefined) {
                let thrown: unknown
                try {
                    applyChanges(v.doc, v.changes)
                } catch (e) {
                    thrown = e
                }
                expect(thrown).toBeInstanceOf(ChangeError)
                expect((thrown as ChangeError).index).toBe(v.error)
            } else {
                expect(applyChanges(v.doc, v.changes)).toEqual(v.result)
            }
        })
    }

    it('leaves its input alone', () => {
        const doc = { a: { b: [{ id: 'x' }] } }
        const copy = structuredClone(doc)
        applyChanges(doc, [{ path: ['a', 'b', { id: 'x' }, 'c'], value: 1 }, { path: ['a', 'd'], value: [] }])
        expect(doc).toEqual(copy)
    })

    it('keeps __proto__ an ordinary key', () => {
        const result: any = applyChanges({}, [{ path: ['__proto__', 'polluted'], value: true }])
        expect(Object.keys(result)).toEqual(['__proto__'])
        expect(({} as any).polluted).toBeUndefined()
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
    })
})

describe('diffSettings', () => {
    it('finds nothing between equal documents', () => {
        const doc = { a: 1, b: { c: [1, { d: null }] }, p: [{ id: 'x', n: 1 }], t: new Date(5) }
        expect(diffSettings(doc, structuredClone(doc))).toEqual([])
        expect(diffSettings({}, {})).toEqual([])
        expect(diffSettings(null, undefined)).toEqual([])
        expect(diffSettings({ a: undefined }, {})).toEqual([])
    })

    it('recurses into objects key by key', () => {
        const base = { terminal: { font: 'Mono', size: 12, old: true }, theme: 'dark' }
        const next = { terminal: { font: 'Fira', size: 12, ligatures: true }, theme: 'dark', hotkeys: { copy: ['C'] } }
        expect(diffSettings(base, next)).toEqual([
            { path: ['terminal', 'old'], delete: true },
            { path: ['terminal', 'font'], value: 'Fira' },
            { path: ['terminal', 'ligatures'], value: true },
            { path: ['hotkeys'], value: { copy: ['C'] } },
        ])
        expect(diffSettings(next, base)).toContainEqual({ path: ['hotkeys'], delete: true })
    })

    it('diffs lists of objects with ids item by item', () => {
        const a = { id: 'a', name: 'A' }
        const b = { id: 'b', name: 'B' }
        const c = { id: 'c', name: 'C' }
        expect(diffSettings({ profiles: [a, b, c] }, { profiles: [{ ...a, name: 'A2' }, c, { id: 'd' }] })).toEqual([
            { path: ['profiles', { id: 'b' }], delete: true },
            { path: ['profiles', { id: 'a' }], value: { id: 'a', name: 'A2' } },
            { path: ['profiles', { id: 'd' }], value: { id: 'd' } },
        ])
        // Reordering alone is no change
        expect(diffSettings({ profiles: [a, b, c] }, { profiles: [c, a, b] })).toEqual([])
        // An empty list is a list of ids too
        expect(diffSettings({ profiles: [] }, { profiles: [a] })).toEqual([{ path: ['profiles', { id: 'a' }], value: a }])
        expect(diffSettings({ profiles: [a] }, { profiles: [] })).toEqual([{ path: ['profiles', { id: 'a' }], delete: true }])
    })

    it('replaces other lists and changes of type whole', () => {
        expect(diffSettings({ l: [1, 2] }, { l: [2, 1] })).toEqual([{ path: ['l'], value: [2, 1] }])
        // Duplicate or missing ids, or a non-string id
        const dup = [{ id: 'a' }, { id: 'a', x: 1 }]
        expect(diffSettings({ l: [{ id: 'a' }] }, { l: dup })).toEqual([{ path: ['l'], value: dup }])
        expect(diffSettings({ l: [{ id: 1 }] }, { l: [{ id: 2 }] })).toEqual([{ path: ['l'], value: [{ id: 2 }] }])
        expect(diffSettings({ l: [{ id: 'a' }] }, { l: [{ name: 'a' }] })).toEqual([{ path: ['l'], value: [{ name: 'a' }] }])
        expect(diffSettings({ a: { b: 1 } }, { a: [1] })).toEqual([{ path: ['a'], value: [1] }])
        expect(diffSettings({ a: 1 }, { a: '1' })).toEqual([{ path: ['a'], value: '1' }])
        expect(diffSettings({ a: null }, { a: { b: 1 } })).toEqual([{ path: ['a'], value: { b: 1 } }])
    })

    it('replaces atomic top-level keys whole', () => {
        const base = { vault: { salt: 'a', contents: 'x' }, other: { salt: 'a' } }
        const next = { vault: { salt: 'b', contents: 'y' }, other: { salt: 'b' } }
        expect(diffSettings(base, next, { atomic: ['vault'] })).toEqual([
            { path: ['vault'], value: next.vault },
            { path: ['other', 'salt'], value: 'b' },
        ])
        expect(diffSettings(base, structuredClone(base), { atomic: ['vault'] })).toEqual([])
    })

    it('copies the values it sends', () => {
        const next = { a: { b: [1] } }
        const [change] = diffSettings({}, next) as { value: any }[]
        change.value.b.push(2)
        expect(next.a.b).toEqual([1])
    })

    it('round-trips through applyChanges', () => {
        const base = {
            a: 1, b: { c: { d: [1, 2] }, e: 'x' }, n: null,
            profiles: [{ id: 'p1', options: { host: 'h' } }, { id: 'p2' }],
            hotkeys: { copy: ['Ctrl-C'] },
        }
        const next = {
            b: { c: { d: [2] }, f: false }, n: { now: 'object' },
            profiles: [{ id: 'p3' }, { id: 'p1', options: { host: 'h2', port: 22 } }],
            hotkeys: {}, extra: [{ id: 'z' }],
        }
        const applied = applyChanges(base, diffSettings(base, next))
        expect(diffSettings(applied, next)).toEqual([])
        expect(deepEqual(applied.b, next.b)).toBe(true)
    })
})

describe('mergeRemote', () => {
    const base = {
        terminal: { font: 'Mono', size: 12 },
        appearance: { theme: 'dark' },
        profiles: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    }

    it('takes remote changes to settings the local side left alone', () => {
        const local = { ...structuredClone(base), terminal: { font: 'Fira', size: 12 } }
        const remote = { ...structuredClone(base), appearance: { theme: 'light' } }
        const { merged, pendingLocal } = mergeRemote(base, local, remote)
        expect(merged).toEqual({ ...base, terminal: { font: 'Fira', size: 12 }, appearance: { theme: 'light' } })
        expect(pendingLocal).toEqual([{ path: ['terminal', 'font'], value: 'Fira' }])
    })

    it('keeps the local value where both sides changed a setting', () => {
        const local = { ...structuredClone(base), terminal: { font: 'Fira', size: 12 } }
        const remote = { ...structuredClone(base), terminal: { font: 'Hack', size: 14 } }
        const { merged, pendingLocal } = mergeRemote(base, local, remote)
        expect(merged.terminal).toEqual({ font: 'Fira', size: 14 })
        expect(pendingLocal).toEqual([{ path: ['terminal', 'font'], value: 'Fira' }])
    })

    it('merges list items by id', () => {
        const local = { ...structuredClone(base), profiles: [{ id: 'a', name: 'A2' }, { id: 'b', name: 'B' }, { id: 'l' }] }
        const remote = { ...structuredClone(base), profiles: [{ id: 'a', name: 'A' }, { id: 'r' }] }
        const { merged, pendingLocal } = mergeRemote(base, local, remote)
        expect(merged.profiles).toEqual([{ id: 'a', name: 'A2' }, { id: 'l' }, { id: 'r' }])
        expect(pendingLocal).toEqual([
            { path: ['profiles', { id: 'a' }], value: { id: 'a', name: 'A2' } },
            { path: ['profiles', { id: 'l' }], value: { id: 'l' } },
        ])
    })

    it('lets a local change inside something the remote removed win', () => {
        const local = { ...structuredClone(base), terminal: { font: 'Fira', size: 12 } }
        const { terminal: _, ...remote } = structuredClone(base)
        const { merged, pendingLocal } = mergeRemote(base, local, remote as typeof base)
        expect(merged.terminal).toEqual({ font: 'Fira', size: 12 })
        expect(pendingLocal).toEqual([{ path: ['terminal'], value: { font: 'Fira', size: 12 } }])
    })

    it('never mixes the fields of an atomic key from both sides', () => {
        const vaultBase = { ...structuredClone(base), vault: { salt: 's0', iv: 'i0', contents: 'c0' } }
        const local = { ...structuredClone(vaultBase), vault: { salt: 's0', iv: 'i1', contents: 'c1' } }
        const remote = { ...structuredClone(vaultBase), vault: { salt: 's2', iv: 'i2', contents: 'c2' } }
        const { merged, pendingLocal } = mergeRemote(vaultBase, local, remote, { atomic: ['vault'] })
        expect(merged.vault).toEqual(local.vault)
        expect(pendingLocal).toEqual([{ path: ['vault'], value: local.vault }])
    })

    it('has nothing pending when only the remote changed', () => {
        const remote = { ...structuredClone(base), extra: 1 }
        expect(mergeRemote(base, structuredClone(base), remote)).toEqual({ merged: remote, pendingLocal: [] })
    })

    it('leaves its inputs alone', () => {
        const local = structuredClone(base)
        const remote = { ...structuredClone(base), extra: { x: 1 } }
        const { merged } = mergeRemote(base, local, remote)
        ;(merged as any).extra.x = 2
        expect(local).toEqual(base)
        expect(remote.extra.x).toBe(1)
    })

    it('merges large lists in linear time, as one change at a time would', () => {
        const profile = (i: number) => ({ id: `p${i}`, name: `P${i}`, options: { host: `h${i}`, port: 22 } })
        const big = { profiles: Array.from({ length: 2000 }, (_, i) => profile(i)), terminal: { fontSize: 12 } }
        const remote = structuredClone(big)
        for (let i = 0; i < 800; i++) {
            remote.profiles[i * 2].name = `R${i}`
        }
        remote.profiles.splice(1, 100)
        remote.profiles.push(...Array.from({ length: 100 }, (_, i) => profile(5000 + i)))
        const local = structuredClone(big)
        local.terminal.fontSize = 14
        local.profiles[0].name = 'L0'
        local.profiles[3].options.port = 2222

        const started = performance.now()
        const result = mergeRemote(big, local, remote)
        const elapsed = performance.now() - started

        // The merge as it was: a copy of the document per remote change
        const slowStarted = performance.now()
        const localPaths = diffSettings(big, local).map(c => c.path)
        let expected: any = structuredClone(local)
        for (const change of diffSettings(big, remote)) {
            if (!localPaths.some(path => path.every((seg, i) => i >= change.path.length || JSON.stringify(seg) === JSON.stringify(change.path[i])))) {
                expected = applyChanges(expected, [change])
            }
        }
        const slowElapsed = performance.now() - slowStarted
        expect(result.merged).toEqual(expected)
        expect(result.merged.profiles[0].name).toBe('L0')
        // Removed remotely, edited locally: kept
        expect(result.merged.profiles.find(p => p.id === 'p3')?.options.port).toBe(2222)
        expect(elapsed).toBeLessThan(slowElapsed / 5)
    })
})
