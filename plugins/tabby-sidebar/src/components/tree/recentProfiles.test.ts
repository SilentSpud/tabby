import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_RECENT_PROFILES, RecentProfilesModel } from './recentProfiles'

const groups = [{ id: 'g', name: 'G', profiles: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }] as any[]

describe('RecentProfilesModel', () => {
    beforeEach(() => {
        window.localStorage.clear()
    })

    it('keeps the last launches, most recent first, without duplicates', () => {
        const model = new RecentProfilesModel(() => true)
        model.record('a')
        model.record('b')
        model.record('a')
        expect(model.resolve(groups).map(p => p.id)).toEqual(['a', 'b'])
        for (let i = 0; i < 10; i++) {
            model.record(`x${i}`)
        }
        expect(model.entries.peek()).toHaveLength(MAX_RECENT_PROFILES)
    })

    it('persists across instances, and skips an id that no longer resolves without forgetting it', () => {
        new RecentProfilesModel(() => true).record('gone')
        const model = new RecentProfilesModel(() => true)
        expect(model.resolve(groups)).toEqual([])
        expect(model.entries.peek()).toEqual(['gone'])
    })

    it('records nothing while the block is off', () => {
        const model = new RecentProfilesModel(() => false)
        model.record('a')
        expect(model.entries.peek()).toEqual([])
    })

    it('keeps a quick connect as its profile, without id or password', () => {
        const model = new RecentProfilesModel(() => true)
        model.recordQuickConnect({ id: 'tmp', type: 'ssh', name: 'host', options: { host: 'h', password: 'secret' } } as any)
        model.recordQuickConnect({ id: 'tmp2', type: 'ssh', name: 'host', options: { host: 'h', password: 'secret' } } as any)
        expect(model.entries.peek()).toEqual([{ type: 'ssh', name: 'host', options: { host: 'h' } }])
        expect(window.localStorage.sidebarPlusRecentProfiles).not.toContain('secret')
    })

    it('ignores a malformed store', () => {
        window.localStorage.sidebarPlusRecentProfiles = '{nope'
        expect(new RecentProfilesModel(() => true).entries.peek()).toEqual([])
    })
})
