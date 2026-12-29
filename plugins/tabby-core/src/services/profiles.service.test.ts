import { describe, expect, it, vi } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import { TranslateService } from '../ui/i18n'
import { ProfilesService } from './profiles.service'
import { QuickConnectProfileProvider } from '../api/profileProvider'
import { NEVER, of } from 'rxjs'

const provider = {
    id: 'ssh',
    name: 'SSH',
    configDefaults: { options: { host: '', port: 22, user: 'root' } },
    getBuiltinProfiles: async () => [],
    getNewTabParameters: async () => ({}),
    getSuggestedName: () => null,
    getDescription: () => '',
    deleteProfile: () => undefined,
}

function profiles (stored: any[], { loaded = false, profileDefaults = {}, groups = [] as any[] } = {}) {
    const store: any = { profiles: stored, profileDefaults, groups }
    const saves: number[] = []
    const config: any = { store, ready$: loaded ? of(true) : NEVER, save: async () => { saves.push(1) } }
    const service = new ProfilesService(
        {} as any, config, {} as any, {} as any, new TranslateService(), {} as any, {} as any,
        [provider as any], null,
    )
    return { service, store, saves }
}

describe('ProfilesService.dropStoredDefaults (Eugeny/tabby#12009)', () => {
    const sshDefaults = {
        ...provider.configDefaults,
        options: { ...provider.configDefaults.options, privateKeys: [], algorithms: { kex: ['a', 'b'], cipher: ['c'] } },
    }

    it('drops copies of the current defaults once the config is loaded, and saves', () => {
        const stored = {
            id: 'ssh:a', type: 'ssh', name: 'A',
            options: { host: 'h', port: 22, privateKeys: [], algorithms: { kex: ['a', 'b'], cipher: ['c'] } },
        }
        Object.assign(provider, { configDefaults: sshDefaults })
        try {
            const { saves } = profiles([stored], { loaded: true })
            // Scalars equal to a default are the user's to keep
            expect(stored.options).toEqual({ host: 'h', port: 22 })
            expect(saves).toHaveLength(1)
        } finally {
            Object.assign(provider, { configDefaults: { options: { host: '', port: 22, user: 'root' } } })
        }
    })

    it('keeps lists that differ from the defaults in effect, global and group ones included', () => {
        const stored = {
            id: 'ssh:a', type: 'ssh', name: 'A', group: 'g',
            options: { host: 'h', privateKeys: [], algorithms: { kex: ['b', 'a'], cipher: ['d'] } },
        }
        Object.assign(provider, { configDefaults: sshDefaults })
        try {
            const { service, saves } = profiles([stored], {
                profileDefaults: { ssh: { options: { privateKeys: ['~/.ssh/id'] } } },
                groups: [{ id: 'g', defaults: { ssh: { options: { algorithms: { cipher: ['d'] } } } } }],
            })
            expect(service.dropStoredDefaults()).toBe(true)
            // [] differs from the global key list: possibly the user's own opt-out
            expect(stored.options).toEqual({ host: 'h', privateKeys: [], algorithms: { kex: ['b', 'a'] } })
            expect(service.dropStoredDefaults()).toBe(false)
            expect(saves).toHaveLength(0)
        } finally {
            Object.assign(provider, { configDefaults: { options: { host: '', port: 22, user: 'root' } } })
        }
    })

    it('skips profiles of providers that are not loaded', () => {
        const stored = { id: 'x:a', type: 'x', name: 'A', options: { privateKeys: [] } }
        const { service } = profiles([stored])
        expect(service.dropStoredDefaults()).toBe(false)
        expect(stored.options).toEqual({ privateKeys: [] })
    })
})

describe('ProfilesService.refreshConfigProxyForProfile', () => {
    it('picks up a profile rewritten by writeProfile since the proxy was built', async () => {
        const stored = { id: 'ssh:custom:a', type: 'ssh', name: 'A', options: { host: 'old.example' } }
        const { service } = profiles([stored])
        const proxy = service.getConfigProxyForProfile(stored as any)
        expect(proxy.options.host).toBe('old.example')

        // The settings tab saves a fresh copy, which replaces `options` wholesale
        await service.writeProfile({ id: 'ssh:custom:a', type: 'ssh', name: 'A', options: { host: 'new.example', port: 2222 } } as any)
        expect(proxy.options.host).toBe('old.example')

        const refreshed: any = service.refreshConfigProxyForProfile(proxy as any)
        expect(refreshed.options.host).toBe('new.example')
        expect(refreshed.options.port).toBe(2222)
        // Defaults still apply to what the profile doesn't set
        expect(refreshed.options.user).toBe('root')
    })

    it('picks up changed provider defaults', () => {
        const stored = { id: 'ssh:custom:a', type: 'ssh', name: 'A', options: { host: 'h' } }
        const { service, store } = profiles([stored])
        const proxy = service.getConfigProxyForProfile(stored as any)
        expect(proxy.options.port).toBe(22)
        store.profileDefaults.ssh = { options: { port: 2022 } }
        expect((service.refreshConfigProxyForProfile(proxy as any) as any).options.port).toBe(2022)
    })

    it('keeps a profile that is not stored, only re-resolving its defaults', () => {
        const { service, store } = profiles([])
        const adHoc = { type: 'ssh', name: 'quick', options: { host: 'adhoc.example' } }
        const proxy = service.getConfigProxyForProfile(adHoc as any)
        store.profileDefaults.ssh = { options: { user: 'admin' } }
        const refreshed: any = service.refreshConfigProxyForProfile(proxy as any)
        expect(refreshed).toBe(proxy)
        expect(refreshed.options.host).toBe('adhoc.example')
        expect(refreshed.options.user).toBe('admin')
    })

    it('returns a profile that is not a ConfigProxy unchanged', () => {
        const { service } = profiles([{ id: 'x', type: 'ssh', name: 'X', options: { host: 'stored' } }])
        const plain: any = { id: 'x', type: 'ssh', name: 'X', options: { host: 'plain' } }
        expect(service.refreshConfigProxyForProfile(plain)).toBe(plain)
    })
})

describe('ProfilesService shared profiles', () => {
    function withSource (getSharedProfiles: () => Promise<any[]>) {
        const store: any = {
            profiles: [{ id: 'mine', type: 'ssh', name: 'Mine' }], profileDefaults: {}, groups: [], profileBlacklist: [],
            terminal: { showBuiltinProfiles: true, showRecentProfiles: 0 },
        }
        const config: any = { store, ready$: NEVER, enabledServices: (x: any[]) => x }
        let shown: any[] = []
        const selector: any = { show: async (_: string, options: any[]) => { shown = options } }
        const builtin = { ...provider, getBuiltinProfiles: async () => [{ id: 'own', type: 'ssh', name: 'Own', isBuiltin: true }] }
        const service = new ProfilesService(
            {} as any, config, {} as any, selector, new TranslateService(), {} as any, {} as any,
            [builtin as any], null, null, [{ getSharedProfiles }],
        )
        return { service, store, shown: () => shown }
    }
    const shared = async () => [{ id: 'shared:1', type: 'ssh', name: 'Bastion', options: { host: 'b' } }]

    it('lists them read-only in a folder of their own, never in the config', async () => {
        const { service, store, shown } = withSource(shared)
        const found = (await service.getProfiles()).find(p => p.id === 'shared:1')
        expect(found).toMatchObject({ isBuiltin: true, group: 'Shared' })
        const groups = await service.getProfileGroups({ includeProfiles: true, includeNonUserGroup: true })
        expect(groups.find(g => g.name === 'Shared')).toMatchObject({ editable: false, profiles: [{ id: 'shared:1' }] })
        void service.showProfileSelector()
        await new Promise(r => setTimeout(r))
        expect(Object.fromEntries(shown().filter(o => o.id).map(o => [o.id, o.group]))).toEqual({ mine: '', own: 'Built-in', 'shared:1': 'Shared' })
        expect(store.profiles.map((p: any) => p.id)).toEqual(['mine'])
        expect((await service.getProfiles({ includeBuiltin: false })).map(p => p.id)).toEqual(['mine'])
    })

    it('lists the others when they fail to load', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const { service } = withSource(async () => { throw new Error('HTTP 500') })
        expect((await service.getProfiles()).map(p => p.id)).toEqual(['mine', 'own'])
        expect(warn).toHaveBeenCalledOnce()
        warn.mockRestore()
    })
})

describe('ProfilesService.newTabParametersForProfile', () => {
    it('opens no tab for a profile its provider launched without one', async () => {
        const { service } = profiles([])
        const launched: any[] = []
        Object.assign(provider, { launchWithoutTab: async (p: any) => { launched.push(p.name); return p.options.host === 'tunnels' } })
        try {
            expect(await service.newTabParametersForProfile({ type: 'ssh', name: 'T', options: { host: 'tunnels' } } as any)).toBeNull()
            expect(await service.newTabParametersForProfile({ type: 'ssh', name: 'S', options: { host: 'shell' } } as any)).toMatchObject({ inputs: { title: 'S' } })
            expect(launched).toEqual(['T', 'S'])
        } finally {
            delete (provider as any).launchWithoutTab
        }
    })
})

describe('ProfilesService.getProfiles', () => {
    it('sorts a copy, leaving the stored profiles in their order', async () => {
        const stored = [
            { id: 'ssh:custom:b', type: 'ssh', name: 'B', options: {} },
            { id: 'ssh:custom:a', type: 'ssh', name: 'A', options: {} },
        ]
        const { service, store } = profiles(stored)
        const list = await service.getProfiles({ includeBuiltin: false })
        expect(list.map(p => p.name)).toEqual(['A', 'B'])
        expect(list).not.toBe(store.profiles)
        expect(store.profiles.map((p: any) => p.name)).toEqual(['B', 'A'])
    })
})

describe('ProfilesService.quickConnectWith', () => {
    class Fake extends QuickConnectProfileProvider<any> {
        configDefaults = { options: {} }
        constructor (public id: string, public quickConnectSchemes: string[] = []) { super() }
        quickConnect (query: string) { return { type: this.id, name: query, options: {} } }
        intoQuickConnectString () { return null }
        getBuiltinProfiles = async () => []
        getNewTabParameters = async () => ({}) as any
        getDescription () { return '' }
    }

    function withProviders (...providers: any[]) {
        return new ProfilesService(
            {} as any, { store: {}, ready$: NEVER } as any, {} as any, {} as any, new TranslateService(), {} as any, {} as any,
            providers, null,
        )
    }

    it('hands a URL to the provider that claims its scheme', () => {
        const service = withProviders(new Fake('ssh'), new Fake('websocket', ['ws', 'wss']))
        const ssh = service.getProviders()[0] as any
        expect(service.quickConnectWith(ssh, 'WSS://host/x')?.type).toBe('websocket')
        expect(service.quickConnectWith(ssh, 'user@host')?.type).toBe('ssh')
        expect(service.quickConnectWith(null, 'host')).toBeNull()
    })
})
