import { describe, expect, it } from 'vitest'
import { ConfigSyncHTTPError } from './configSyncApi'
import {
    canMergeWhole, changedElsewhere, hasLocalChanges, isRevisionConflict, keepUnsyncedParts, localChanges, mergeDocuments, mergeOpened, openEncrypted,
    parseDocument, perSettingBase, perSettingRefusal,
} from './configSyncStrategy'

const status = (s: number) => new ConfigSyncHTTPError(`failed: ${s}`, s)

describe('config sync strategy', () => {
    it('parses a synced document without the local sync settings', () => {
        expect(parseDocument('a: 1\nconfigSync: { token: t }\n')).toEqual({ a: 1 })
        expect(parseDocument('')).toEqual({})
        expect(parseDocument('- a\n')).toEqual({})
    })

    it('keeps the other side\'s copy of the optional parts that don\'t sync here', () => {
        const target: any = { hotkeys: 'mine', appearance: 'mine', vault: 'mine', terminal: 'mine' }
        keepUnsyncedParts(target, { hotkeys: 'theirs', appearance: 'theirs', terminal: 'theirs' }, { hotkeys: true, appearance: false })
        // Unset counts as off, and a part the other side lacks goes from this one too
        expect(target).toEqual({ hotkeys: 'mine', appearance: 'theirs', vault: undefined, terminal: 'mine' })
        expect('vault' in target).toBe(true)
    })

    it('goes per setting only from a plaintext base', () => {
        expect(perSettingBase({ a: 1 })).toEqual({ a: 1 })
        expect(perSettingBase({ encrypted: true, vault: {} })).toBeNull()
        expect(perSettingBase(null)).toBeNull()
    })

    it('sends the vault whole', () => {
        expect(localChanges({ vault: { iv: 'a', data: 'x' } }, { vault: { iv: 'b', data: 'y' } }))
            .toEqual([{ path: ['vault'], value: { iv: 'b', data: 'y' } }])
    })

    it('tells the refusals that fall back to a whole document from failures', () => {
        expect(perSettingRefusal(status(409))).toBe('document')
        expect(perSettingRefusal(status(404))).toBe('endpoint')
        expect(perSettingRefusal(status(405))).toBe('endpoint')
        for (const error of [status(412), status(500), status(400), new Error('offline')]) {
            expect(perSettingRefusal(error)).toBeNull()
        }
        expect(isRevisionConflict(status(412))).toBe(true)
        expect(isRevisionConflict(status(409))).toBe(false)
        expect(isRevisionConflict(new Error('412'))).toBe(false)
    })

    it('sees other clients\' changes in the server\'s answer', () => {
        const changes = [{ path: ['a'], value: 2 }]
        expect(changedElsewhere({ a: 1 }, changes, { a: 2 })).toBeNull()
        expect(changedElsewhere({ a: 1 }, changes, { a: 2, b: 3 })).toEqual({ a: 2 })
    })

    it('merges the remote changes, keeping the local value of a clash', () => {
        const base = { a: 1, b: 1 }
        expect(mergeDocuments(base, { a: 2, b: 1 }, { a: 3, b: 3 })).toEqual({ a: 2, b: 3 })
        expect(mergeDocuments(base, { a: 2, b: 1 }, base)).toBeNull()
        expect(hasLocalChanges({ a: 1 }, { a: 2 })).toBe(true)
        expect(hasLocalChanges({ a: 1 }, { a: 1 })).toBe(false)
    })

    it('merges whole documents only with a base and matching encryption', () => {
        expect(canMergeWhole(null, {}, {})).toBe(false)
        expect(canMergeWhole({}, {}, {})).toBe(true)
        expect(canMergeWhole({ encrypted: true }, { encrypted: true }, { encrypted: true })).toBe(true)
        expect(canMergeWhole({}, {}, { encrypted: true })).toBe(false)
        expect(canMergeWhole({ encrypted: true }, {}, { encrypted: true })).toBe(false)
    })

    it('merges encrypted documents secret by secret', async () => {
        const decrypt = async (stored: any) => stored
        const secret = (host: string, value: string) => ({ type: 'ssh:password', key: { host }, value })
        const doc = (secrets: any[], config = {}, parts?: any) => ({
            vault: { config, secrets },
            ...parts ? { encryptedSyncParts: { config: parts, secrets: [] } } : {},
        })
        const base = await openEncrypted(doc([secret('a', '1')]), decrypt as any)
        const local = await openEncrypted(doc([secret('a', '1')], { x: 1 }), decrypt as any)
        const remote = await openEncrypted(doc([secret('a', '1'), secret('b', '2')], {}, { p: 1 }), decrypt as any)
        expect(remote.parts).toEqual({ p: 1 })
        expect(remote.secrets[1].id).toBe(JSON.stringify(['ssh:password', { host: 'b' }]))

        const { merged, vault, pending } = mergeOpened(base, local, remote)
        expect(merged.parts).toEqual({ p: 1 })
        expect(vault).toEqual({ config: { x: 1 }, secrets: [secret('a', '1'), secret('b', '2')] })
        expect(pending).toBe(true)

        expect(mergeOpened(base, base, base)).toMatchObject({ vault: null, pending: false })
    })
})
