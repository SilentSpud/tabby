import { afterEach, describe, expect, it, vi } from 'vitest'
import { orderByDependencies, ProfileStartupError, ProfileStartupService, PROFILE_EXPECT_TIMEOUT } from './profileStartup.service'

/** Profiles whose dependencies are their `options.after` */
const provider = { id: 'test', getStartupDependencies: (p: any) => p.options.after ?? [] }
const create = () => new ProfileStartupService({ getAll: () => [provider] } as any)
const profile = (id: string, ...after: string[]) => ({ id, type: 'test', name: id, options: { after } })
const ids = (items: { id: string }[]) => items.map(x => x.id)

afterEach(() => {
    vi.useRealTimers()
})

describe('orderByDependencies', () => {
    const order = (items: ReturnType<typeof profile>[]) => ids(orderByDependencies(items, x => x.id, x => x.options.after))

    it('moves dependencies first and keeps the order otherwise', () => {
        expect(order([profile('a'), profile('db', 'jump'), profile('b'), profile('jump')])).toEqual(['a', 'jump', 'db', 'b'])
    })

    it('orders a chain', () => {
        expect(order([profile('c', 'b'), profile('b', 'a'), profile('a')])).toEqual(['a', 'b', 'c'])
    })

    it('ignores dependencies outside the batch and gets through a loop', () => {
        expect(order([profile('x', 'elsewhere'), profile('a', 'b'), profile('b', 'a')])).toEqual(['x', 'b', 'a'])
    })
})

describe('ProfileStartupService', () => {
    it('orders a batch and only waits for the members others depend on', async () => {
        vi.useFakeTimers()
        const startup = create()
        const batch = startup.prepareBatch([profile('c', 'b'), profile('plain'), profile('b', 'a'), profile('a')], x => x)
        expect(ids(batch)).toEqual(['a', 'b', 'c', 'plain'])
        expect(['a', 'b', 'c', 'plain'].map(id => startup.isPending(id))).toEqual([true, true, false, false])
    })

    it('does not wait when nothing is starting', async () => {
        expect(await create().waitFor('a', 1000)).toBe(false)
    })

    it('waits for a start in progress and then lets the dependent go on', async () => {
        const startup = create()
        const start = startup.begin('jump')
        let waited: boolean|null = null
        const waiting = startup.waitFor('jump', 1000).then(x => { waited = x })
        await Promise.resolve()
        expect(waited).toBeNull()
        start.done()
        await waiting
        expect(waited).toBe(true)
        expect(startup.isPending('jump')).toBe(false)
    })

    it('waits for an expected profile to begin, then for its start', async () => {
        vi.useFakeTimers()
        const startup = create()
        startup.expect(['jump'])
        const waiting = startup.waitFor('jump', 60000)
        await vi.advanceTimersByTimeAsync(1000)
        const start = startup.begin('jump')
        await vi.advanceTimersByTimeAsync(1000)
        start.done()
        expect(await waiting).toBe(true)
    })

    it('goes on alone when an expected profile never begins', async () => {
        vi.useFakeTimers()
        const startup = create()
        startup.expect(['jump'])
        const waiting = startup.waitFor('jump', 60000)
        await vi.advanceTimersByTimeAsync(PROFILE_EXPECT_TIMEOUT)
        expect(await waiting).toBe(false)
    })

    it('passes the failure of the awaited start on', async () => {
        const startup = create()
        const start = startup.begin('jump')
        const waiting = startup.waitFor('jump', 1000)
        start.fail(new Error('Authentication failed'))
        const error = await waiting.catch(e => e)
        expect(error).toBeInstanceOf(ProfileStartupError)
        expect(error).toMatchObject({ reason: 'failed', message: 'Authentication failed' })
        // A later failure or success of the same start changes nothing
        start.done()
        expect(startup.isPending('jump')).toBe(false)
    })

    it('gives up after the timeout', async () => {
        vi.useFakeTimers()
        const startup = create()
        startup.begin('jump')
        const waiting = startup.waitFor('jump', 5000).catch(e => e)
        await vi.advanceTimersByTimeAsync(5000)
        expect(await waiting).toMatchObject({ reason: 'timeout' })
    })

    it('keeps the newer of two starts of one profile', async () => {
        const startup = create()
        const first = startup.begin('jump')
        const second = startup.begin('jump')
        first.fail(new Error('closed'))
        expect(startup.isPending('jump')).toBe(true)
        const waiting = startup.waitFor('jump', 1000)
        second.done()
        expect(await waiting).toBe(true)
    })
})
