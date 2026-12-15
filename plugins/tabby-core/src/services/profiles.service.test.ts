import { describe, expect, it } from 'vitest'
import { TranslateService } from '../ui/i18n'
import { ProfilesService } from './profiles.service'
import { QuickConnectProfileProvider } from '../api/profileProvider'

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

function profiles (stored: any[]) {
    const store: any = { profiles: stored, profileDefaults: {}, groups: [] }
    const config: any = { store }
    const service = new ProfilesService(
        {} as any, config, {} as any, {} as any, new TranslateService(), {} as any, {} as any,
        [provider as any], null,
    )
    return { service, store }
}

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
            {} as any, { store: {} } as any, {} as any, {} as any, new TranslateService(), {} as any, {} as any,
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
