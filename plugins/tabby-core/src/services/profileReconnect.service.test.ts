import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { SplitTabComponent } from '../components/splitTab.component'
import { ProfileReconnectService } from './profileReconnect.service'

const stored = [
    { id: 'shell', type: 'local', name: 'Shell', reconnectOnStart: true, options: {} },
    { id: 'tunnels', type: 'ssh', name: 'Tunnels', reconnectOnStart: true, options: {} },
    { id: 'plain', type: 'ssh', name: 'Plain', options: {} },
    { id: 'quick', type: 'ssh', name: 'Quick', reconnectOnStart: true, isQuickConnect: true, options: {} },
    { id: 'recovered', type: 'ssh', name: 'Recovered', reconnectOnStart: true, options: {} },
]

function create ({ tabs = [] as any[], running = [] as string[] } = {}) {
    const app = { tabs, tabsChanged$: new Subject<void>() }
    const launched: string[] = []
    const profiles = {
        getProviders: () => [{ getRunningProfileIds: () => running }, {}],
        getProfiles: async () => stored,
        getConfigProxyForProfile: (p: any) => ({ reconnectOnStart: false, isQuickConnect: false, isTemplate: false, ...p }),
        launchProfile: vi.fn(async (p: any) => { launched.push(p.id) }),
        prepareLaunchBatch: vi.fn((list: any[]) => list),
    }
    const warn = vi.fn()
    const service = new ProfileReconnectService(app as any, profiles as any, { create: () => ({ warn }) } as any)
    return { service, app, launched, profiles, warn }
}

const saved = () => JSON.parse(window.localStorage.openProfiles)

beforeEach(() => {
    window.localStorage.clear()
})

afterEach(() => {
    vi.useRealTimers()
})

describe('ProfileReconnectService', () => {
    it('lists the profiles of tabs, split panes and tab-less connections once each', () => {
        const split = Object.assign(Object.create(SplitTabComponent.prototype), {
            getAllTabs: () => [{ profile: { id: 'a' } }, { profile: { id: 'b' } }, {}],
        })
        const { service } = create({ tabs: [{ profile: { id: 'a' } }, split, { profile: {} }], running: ['c', 'a'] })
        expect(service.getOpenProfileIds()).toEqual(['a', 'b', 'c'])
    })

    it('relaunches what was open and asks for it, skipping what tab recovery reopened', async () => {
        window.localStorage.openProfiles = JSON.stringify(['shell', 'tunnels', 'plain', 'quick', 'recovered', 'deleted'])
        const { service, launched } = create({ tabs: [{ profile: { id: 'recovered' } }] })
        await service.restore()
        expect(launched).toEqual(['shell', 'tunnels'])
    })

    it('launches in the order the profiles start in, jump hosts first', async () => {
        window.localStorage.openProfiles = JSON.stringify(['shell', 'tunnels'])
        const { service, launched, profiles } = create()
        // As if "shell" went through "tunnels"
        profiles.prepareLaunchBatch.mockImplementationOnce((list: any[]) => [...list].reverse())
        await service.restore()
        expect(profiles.prepareLaunchBatch).toHaveBeenCalledWith([stored[0], stored[1]])
        expect(launched).toEqual(['tunnels', 'shell'])
    })

    it('keeps the last session\'s list until it has been read', async () => {
        vi.useFakeTimers()
        window.localStorage.openProfiles = JSON.stringify(['shell'])
        const { service, app } = create({ tabs: [{ profile: { id: 'plain' } }] })
        app.tabsChanged$.next()
        await vi.advanceTimersByTimeAsync(1500)
        service.save()
        expect(saved()).toEqual(['shell'])

        vi.useRealTimers()
        await service.restore()
        expect(saved()).toEqual(['plain'])
    })

    it('saves when tabs or tab-less connections change, after a pause', async () => {
        vi.useFakeTimers()
        const running: string[] = []
        const { service, app } = create({ running })
        await service.restore()
        running.push('tunnels')
        service.notifyRunningChanged()
        app.tabsChanged$.next()
        expect(saved()).toEqual([])
        await vi.advanceTimersByTimeAsync(1000)
        expect(saved()).toEqual(['tunnels'])
    })

    it('goes on with the next profile when one fails to launch', async () => {
        window.localStorage.openProfiles = JSON.stringify(['shell', 'tunnels'])
        const { service, launched, profiles, warn } = create()
        profiles.launchProfile.mockRejectedValueOnce(new Error('no shell'))
        await service.restore()
        expect(launched).toEqual(['tunnels'])
        expect(warn).toHaveBeenCalledWith('Could not reconnect', 'shell', expect.any(Error))
    })

    it('stops once its injector is destroyed, even mid-restore', async () => {
        vi.useFakeTimers()
        window.localStorage.openProfiles = JSON.stringify(['shell', 'tunnels'])
        const { service, app, launched, profiles } = create()
        const getProviders = vi.spyOn(profiles, 'getProviders')
        profiles.launchProfile.mockImplementationOnce(async (p: any) => {
            launched.push(p.id)
            service.ngOnDestroy()
        })
        await service.restore()
        expect(launched).toEqual(['shell'])
        getProviders.mockClear()
        app.tabsChanged$.next()
        await vi.advanceTimersByTimeAsync(1500)
        // Providers live in the destroyed injector
        expect(getProviders).not.toHaveBeenCalled()
    })

    it('ignores a list that is not one', async () => {
        window.localStorage.openProfiles = '{"broken"'
        const { service, launched } = create()
        await service.restore()
        expect(launched).toEqual([])
    })
})
