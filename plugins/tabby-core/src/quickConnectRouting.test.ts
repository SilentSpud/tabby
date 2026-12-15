import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { corePlugin } from './index'
import { ProfileCLIHandler } from './cli'
import { ProfileProvider, QuickConnectProfileProvider, type PartialProfile, type Profile } from './api/profileProvider'
import { ProfilesService } from './services/profiles.service'
import { CommandPaletteService } from './services/commandPalette.service'
import { AppService } from './services/app.service'
import { ConfigService } from './services/config.service'
import { HotkeysService } from './services/hotkeys.service'
import { LogService } from './services/log.service'
import { SelectorService } from './services/selector.service'
import { ProfileReconnectService } from './services/profileReconnect.service'
import { PlatformService } from './api/platform'
import { HostWindowService } from './api/hostWindow'
import { TranslateService } from './ui/i18n'
import type { SelectorOption } from './api/selector'
import type { CLIEvent } from './api/cli'

// Stand-ins parsing like the built-in providers, registered in the built-in order
abstract class Fake extends QuickConnectProfileProvider<any> {
    configDefaults = { options: {} }
    getBuiltinProfiles = async () => []
    getNewTabParameters = async () => ({}) as any
    getDescription () { return '' }
    intoQuickConnectString () { return null }
}
class Local extends ProfileProvider<any> {
    id = 'local'
    name = 'Local'
    configDefaults = { options: {} }
    getBuiltinProfiles = async () => []
    getNewTabParameters = async () => ({}) as any
    getDescription () { return '' }
}
class SSH extends Fake {
    id = 'ssh'
    name = 'SSH'
    quickConnect (query: string) {
        const at = query.lastIndexOf('@')
        const [host, port] = query.slice(at + 1).split(':')
        return { type: 'ssh', name: query, options: { host, user: at < 0 ? undefined : query.slice(0, at), port: port ? parseInt(port) : 22 } }
    }
}
class Telnet extends Fake {
    id = 'telnet'
    name = 'Telnet'
    quickConnect (query: string) {
        const [host, port] = query.split(':')
        return { type: 'telnet', name: query, options: { host, port: port ? parseInt(port) : 23 } }
    }
}
class WebSocket extends Fake {
    id = 'websocket'
    name = 'WebSocket'
    quickConnectSchemes = ['ws', 'wss']
    quickConnect (query: string) {
        return /^wss?:\/\/[^/\s]+/i.test(query.trim()) ? { type: 'websocket', name: query, options: { url: query.trim() } } : null
    }
}
class Serial extends Fake {
    id = 'serial'
    name = 'Serial'
    quickConnect (query: string) {
        return { type: 'serial', name: query, options: { port: query.split('@')[0] } }
    }
}

const QUERIES = ['host', 'user@host:2222', 'ssh://host', 'telnet://host', 'ws://host/x', 'WSS://host/x', 'gopher://host', 'ws://']

// The provider each query ends up with, by the provider it was typed for
const ROUTES: Record<string, (string|null)[]> = {
    ssh: ['ssh', 'ssh', 'ssh', 'ssh', 'websocket', 'websocket', 'ssh', null],
    telnet: ['telnet', 'telnet', 'telnet', 'telnet', 'websocket', 'websocket', 'telnet', null],
    websocket: [null, null, null, null, 'websocket', 'websocket', null, null],
    serial: ['serial', 'serial', 'serial', 'serial', 'websocket', 'websocket', 'serial', null],
}
const QC_IDS = Object.keys(ROUTES)

function setup () {
    const providers = [new Local(), new SSH(), new Telnet(), new WebSocket(), new Serial()]
    const store: any = {
        profiles: [], profileDefaults: {}, groups: [], profileBlacklist: [], hotkeys: {},
        defaultQuickConnectProvider: 'telnet',
        terminal: { showBuiltinProfiles: false, showRecentProfiles: 3 },
    }
    const config: any = { store, ready$: new Subject(), enabledServices: (x: any[]) => x, save: vi.fn() }
    let shown: SelectorOption<any>[] = []
    const selector: any = { active: false, show: vi.fn(async (_title: string, options: SelectorOption<any>[]) => { shown = options }) }
    const notifications: any = { error: vi.fn() }
    const translate = new TranslateService()
    const service = new ProfilesService({} as any, config, notifications, selector, translate, {} as any, {} as any, providers, null)
    const launched: PartialProfile<Profile>[] = []
    service.launchProfile = vi.fn(async (p: PartialProfile<Profile>) => { launched.push(p); return null }) as any
    const opened: PartialProfile<Profile>[] = []
    service.openNewTabForProfile = vi.fn(async (p: PartialProfile<Profile>) => { opened.push(p); return null }) as any
    return { service, config, selector, notifications, translate, launched, opened, shown: () => shown }
}

const types = (profiles: (PartialProfile<Profile>|null|undefined)[]) => profiles.map(p => p?.type ?? null)

describe('quick connect routing', () => {
    it('ProfilesService.quickConnect: a claimed scheme, else the first provider that parses it', async () => {
        const { service, notifications } = setup()
        const results: (PartialProfile<Profile>|null)[] = []
        for (const q of QUERIES) {
            results.push(await service.quickConnect(q))
        }
        // A claimed scheme its owner rejects falls through to the others
        expect(types(results)).toEqual(['ssh', 'ssh', 'ssh', 'ssh', 'websocket', 'websocket', 'ssh', 'ssh'])
        expect(results[1]!.options).toEqual({ host: 'host', user: 'user', port: 2222 })
        expect(notifications.error).not.toHaveBeenCalled()
    })

    it('ProfilesService.quickConnect: reports a query nothing parses', async () => {
        const { service, notifications } = setup()
        ;(service as any).profileProviders = [new Local(), new WebSocket()]
        expect(await service.quickConnect('host')).toBeNull()
        expect(notifications.error).toHaveBeenCalledWith('Could not parse "host"')
    })

    it('ProfilesService.quickConnectWith: a claimed scheme wins over the provider', () => {
        const { service } = setup()
        const byId = (id: string) => service.getProviders().find(x => x.id === id) as QuickConnectProfileProvider<any>
        for (const id of QC_IDS) {
            expect(types(QUERIES.map(q => service.quickConnectWith(byId(id), q))), id).toEqual(ROUTES[id])
        }
        expect(types(QUERIES.map(q => service.quickConnectWith(null, q)))).toEqual([null, null, null, null, 'websocket', 'websocket', null, null])
    })

    it('ProfilesService.routeQuickConnect: the provider and the profile, by provider or id', () => {
        const { service } = setup()
        for (const id of QC_IDS) {
            const routes = QUERIES.map(q => service.routeQuickConnect(q, id))
            expect(routes.map(r => r?.provider.id ?? null), id).toEqual(ROUTES[id])
            expect(types(routes.map(r => r?.profile)), id).toEqual(ROUTES[id])
        }
        expect(service.routeQuickConnect('ws://host', 'local')).toBeNull()
        expect(service.routeQuickConnect('ws://host', 'nope')).toBeNull()
        expect(service.routeQuickConnect('ws://')?.provider.id).toBe('ssh')
        expect(service.getQuickConnectOffers().map(x => [x.provider.id, x.isDefault])).toEqual([['ssh', false], ['telnet', true], ['websocket', false], ['serial', false]])
    })

    it('profile selector: one offer per provider, the default one first', async () => {
        const { service, selector, shown } = setup()
        const offers = async () => {
            selector.show.mockClear()
            const picked = service.showProfileSelector()
            await vi.waitFor(() => expect(selector.show).toHaveBeenCalledOnce())
            return { picked, offers: shown().filter(x => x.freeInputPattern) }
        }
        const listed = (await offers()).offers
        expect(listed.map(x => [x.name, x.description, x.weight])).toEqual([
            ['Quick connect', '(SSH)', 1], ['Quick connect', '(TELNET)', 0], ['Quick connect', '(WEBSOCKET)', 1], ['Quick connect', '(SERIAL)', 1],
        ])
        expect(listed[0].freeInputPattern).toBe('Connect to "%s"...')
        for (const [i, id] of QC_IDS.entries()) {
            const results: (PartialProfile<Profile>|null)[] = []
            for (const q of QUERIES) {
                const { picked, offers: listed } = await offers()
                listed[i].callback!(q)
                results.push(await picked)
            }
            expect(types(results), id).toEqual(ROUTES[id])
        }
    })

    it('command palette: one quick connect item per provider, launching what it parses', async () => {
        const { service, config, translate, launched } = setup()
        const commands: any = { getActiveContexts: () => [], getCommandsWithContexts: async () => [] }
        const palette = new CommandPaletteService(commands, service, { tabs: [] } as any, config, {} as any, { active: false } as any, translate)
        const items = (await palette.getItems()).filter(x => x.kind === 'quick-connect')
        expect(items.map(x => [x.id, x.category, x.providerId, x.label, x.transient])).toEqual(QC_IDS.map(id => [
            `quick-connect:${id}`, service.getProviders().find(p => p.id === id)!.name, id, 'Connect to "%s"...', true,
        ]))
        for (const [i, id] of QC_IDS.entries()) {
            launched.length = 0
            const results: (string|null)[] = []
            for (const q of QUERIES) {
                const before = launched.length
                await items[i].run(q)
                results.push(launched.length > before ? launched[launched.length - 1].type : null)
            }
            expect(results, id).toEqual(ROUTES[id])
        }
    })

    it('provider selector hotkey: a quick connect offer for that provider only', async () => {
        const { service, config, selector, translate, opened, shown } = setup()
        const hotkey$ = new Subject<string>()
        const services = new Map<unknown, unknown>([
            [AppService, { tabsRecovered$: new Subject(), ready$: new Subject(), tabs: [] }],
            [ConfigService, config],
            [PlatformService, { getAppVersion: () => '0', setErrorHandler: () => null }],
            [HotkeysService, { hotkey$, keyEvent$: new Subject() }],
            [ProfilesService, service],
            [HostWindowService, { windowCloseRequest$: new Subject() }],
            [LogService, { create: () => ({ info: () => null }) }],
            [ProfileReconnectService, { restore: async () => null }],
            [SelectorService, selector],
            [TranslateService, translate],
        ])
        corePlugin.bootstrap!({ get: (token: unknown) => services.get(token) ?? {} } as any)

        hotkey$.next('profile-selectors.local')
        await vi.waitFor(() => expect(selector.show).toHaveBeenCalledOnce())
        expect(shown()).toEqual([])

        for (const id of QC_IDS) {
            opened.length = 0
            selector.show.mockClear()
            hotkey$.next(`profile-selectors.${id}`)
            await vi.waitFor(() => expect(selector.show).toHaveBeenCalledOnce())
            const offers = shown().filter(x => x.freeInputPattern)
            expect(offers.map(x => [x.name, x.description])).toEqual([['Quick connect', `(${id.toUpperCase()})`]])
            const results: (string|null)[] = []
            for (const q of QUERIES) {
                const before = opened.length
                offers[0].callback!(q)
                results.push(opened.length > before ? opened[opened.length - 1].type : null)
            }
            expect(results, id).toEqual(ROUTES[id])
        }
    })

    it('CLI and tabby://: routed like the selector, confirmed under the real provider', async () => {
        const { service, translate, opened } = setup()
        const messages: string[] = []
        const handler = new ProfileCLIHandler(
            service,
            { bringToFront: vi.fn() } as any,
            { confirm: vi.fn(async (_e: unknown, _a: unknown, message: string) => { messages.push(message); return true }) } as any,
            translate,
        )
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const event = (providerId: string, query: string): CLIEvent => ({ argv: { _: ['quickConnect'], providerId, query, fromUrl: true }, cwd: '/', secondInstance: true })
        for (const id of QC_IDS) {
            opened.length = 0
            messages.length = 0
            const results: (string|null)[] = []
            for (const q of QUERIES) {
                const before = opened.length
                expect(await handler.handle(event(id, q))).toBe(true)
                results.push(opened.length > before ? opened[opened.length - 1].type : null)
            }
            expect(results, id).toEqual(ROUTES[id])
            expect(messages).toEqual(QUERIES.flatMap((q, i) => ROUTES[id][i] ? [`A tabby:// link wants to open "${ROUTES[id][i]}: ${q}". Continue?`] : []))
        }

        messages.length = 0
        expect(await handler.handle(event('local', 'host'))).toBe(true)
        expect(await handler.handle(event('nope', 'host'))).toBe(true)
        expect(messages).toEqual([])
        expect(errors).toHaveBeenCalledWith('Requested provider "nope" not found. Available providers: ssh, telnet, websocket, serial')
        errors.mockRestore()
    })
})
