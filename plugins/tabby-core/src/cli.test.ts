import { describe, expect, it, vi } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import { ProfileCLIHandler } from './cli'
import { LinkConfirmationService } from './services/linkConfirmation.service'
import { TranslateService } from './ui/i18n'
import type { CLIEvent } from './api/cli'

/**
 * A handler with one quick connect provider, a profile "Prod" and one recent profile; `response`
 * answers the confirmation (0 opens, 1 cancels), `checkbox` is "Don't ask again"
 */
function handler (response: number, checkbox = false) {
    const prompts: any[] = []
    const provider = { id: 'ssh', quickConnect: (query: string) => ({ type: 'ssh', name: query, options: { host: query } }) }
    const self = Object.create(ProfileCLIHandler.prototype)
    const config = { store: { linkConfirmations: {} as Record<string, string> }, save: vi.fn() }
    const modals = { open: (_c: unknown, props: any) => { prompts.push(props); return { result: Promise.resolve({ response, checkboxChecked: checkbox }) } } }
    self.translate = new TranslateService()
    self.linkConfirmation = new LinkConfirmationService(config as any, modals as any, { bringToFront: vi.fn() } as any, { notice: vi.fn() } as any, self.translate)
    const openNewTabForProfile = vi.fn()
    const prod = { type: 'ssh', name: 'Prod', options: {} }
    const recent = { type: 'ssh', name: 'Recent box', options: {} }
    self.profiles = { getQuickConnectOffers: () => [{ provider }], routeQuickConnect: (q: string) => ({ provider, profile: provider.quickConnect(q) }), openNewTabForProfile, getProfiles: async () => [prod], getRecentProfiles: () => [recent] }
    self.hostWindow = { bringToFront: vi.fn() }
    return { self: self as ProfileCLIHandler, prompts, openNewTabForProfile, config, prod, recent }
}

const quickConnect = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['quickConnect'], providerId: 'ssh', query: 'evil.example', fromUrl }, cwd: '/', secondInstance: true })
const profile = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['profile'], profileName: 'Prod', fromUrl }, cwd: '/', secondInstance: true })
const recent = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['recent'], profileNumber: 0, fromUrl }, cwd: '/', secondInstance: true })

describe('profile CLI handler, quickConnect', () => {
    it('connects from the command line without asking', async () => {
        const { self, prompts, openNewTabForProfile } = handler(1)
        expect(await self.handle(quickConnect())).toBe(true)
        expect(prompts).toEqual([])
        expect(openNewTabForProfile).toHaveBeenCalledOnce()
    })

    it('asks before connecting where a tabby:// link says', async () => {
        const cancelled = handler(1)
        expect(await cancelled.self.handle(quickConnect(true))).toBe(true)
        expect(cancelled.prompts[0].message).toBe('A tabby:// link wants to open "ssh: evil.example". Continue?')
        expect(cancelled.prompts[0].checkboxLabel).toBe('Don\'t ask again')
        expect(cancelled.openNewTabForProfile).not.toHaveBeenCalled()

        const accepted = handler(0)
        await accepted.self.handle(quickConnect(true))
        expect(accepted.openNewTabForProfile).toHaveBeenCalledOnce()
    })

    it('names the provider that will handle the link, not the one it claims', async () => {
        const { self, prompts } = handler(1)
        ;(self as any).profiles.routeQuickConnect = (q: string) => ({ provider: { id: 'websocket' }, profile: { type: 'websocket', name: q, options: { url: q } } })
        await self.handle({ argv: { _: ['quickConnect'], providerId: 'ssh', query: 'wss://evil.example', fromUrl: true }, cwd: '/', secondInstance: true })
        expect(prompts[0].message).toBe('A tabby:// link wants to open "websocket: wss://evil.example". Continue?')
    })

    it('does not ask about a query nothing can open', async () => {
        const { self, prompts, openNewTabForProfile } = handler(0)
        ;(self as any).profiles.routeQuickConnect = () => null
        await self.handle(quickConnect(true))
        await self.handle({ argv: { _: ['quickConnect'], providerId: 'nope', query: 'x', fromUrl: true }, cwd: '/', secondInstance: true })
        expect(prompts).toEqual([])
        expect(openNewTabForProfile).not.toHaveBeenCalled()
    })

    it('stops asking after "Don\'t ask again"', async () => {
        const { self, prompts, openNewTabForProfile, config } = handler(0, true)
        await self.handle(quickConnect(true))
        await self.handle(quickConnect(true))
        expect(prompts).toHaveLength(1)
        expect(openNewTabForProfile).toHaveBeenCalledTimes(2)
        expect(config.store.linkConfirmations).toEqual({ quickConnect: 'allow' })
    })
})

describe('profile CLI handler, profile and recent', () => {
    it('opens from the command line without asking', async () => {
        const { self, prompts, openNewTabForProfile, prod, recent: recentProfile } = handler(1)
        expect(await self.handle(profile())).toBe(true)
        expect(await self.handle(recent())).toBe(true)
        expect(prompts).toEqual([])
        expect(openNewTabForProfile.mock.calls).toEqual([[prod], [recentProfile]])
    })

    it('asks before a tabby:// link opens a profile, naming it', async () => {
        const cancelled = handler(1)
        await cancelled.self.handle(profile(true))
        await cancelled.self.handle(recent(true))
        expect(cancelled.prompts.map(x => x.message)).toEqual([
            'A tabby:// link wants to open "Prod". Continue?',
            'A tabby:// link wants to open "Recent box". Continue?',
        ])
        expect(cancelled.openNewTabForProfile).not.toHaveBeenCalled()

        const accepted = handler(0)
        await accepted.self.handle(profile(true))
        await accepted.self.handle(recent(true))
        expect(accepted.openNewTabForProfile.mock.calls).toEqual([[accepted.prod], [accepted.recent]])
    })

    it('remembers "Don\'t ask again" separately for profile and recent', async () => {
        const { self, prompts, config } = handler(1, true)
        await self.handle(profile(true))
        expect(config.store.linkConfirmations).toEqual({ profile: 'deny' })
        await self.handle(profile(true))
        expect(prompts).toHaveLength(1)
        await self.handle(recent(true))
        expect(prompts).toHaveLength(2)
    })

    it('does not ask about a profile that does not exist', async () => {
        const { self, prompts } = handler(0)
        await self.handle({ argv: { _: ['profile'], profileName: 'Nope', fromUrl: true }, cwd: '/', secondInstance: true })
        await self.handle({ argv: { _: ['recent'], profileNumber: 5, fromUrl: true }, cwd: '/', secondInstance: true })
        expect(prompts).toEqual([])
    })
})
