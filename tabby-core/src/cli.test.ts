import { describe, expect, it, vi } from 'vitest'
import { ProfileCLIHandler } from './cli'
import { QuickConnectProfileProvider } from './api/profileProvider'
import { TranslateService } from './ui/i18n'
import type { CLIEvent } from './api/cli'

/** A handler with one quick connect provider; `response` answers the confirmation */
function handler (response: number) {
    const boxes: any[] = []
    const provider = Object.create(QuickConnectProfileProvider.prototype)
    provider.id = 'ssh'
    provider.quickConnect = (query: string) => ({ type: 'ssh', name: query, options: { host: query } })
    const self = Object.create(ProfileCLIHandler.prototype)
    self.platform = { showMessageBox: async (options: any) => { boxes.push(options); return { response } } }
    self.translate = new TranslateService()
    const openNewTabForProfile = vi.fn()
    self.profiles = { getProviders: () => [provider], openNewTabForProfile }
    self.hostWindow = { bringToFront: vi.fn() }
    return { self: self as ProfileCLIHandler, boxes, openNewTabForProfile }
}

const quickConnect = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['quickConnect'], providerId: 'ssh', query: 'evil.example', fromUrl }, cwd: '/', secondInstance: true })

describe('profile CLI handler, quickConnect', () => {
    it('connects from the command line without asking', async () => {
        const { self, boxes, openNewTabForProfile } = handler(1)
        expect(await self.handle(quickConnect())).toBe(true)
        expect(boxes).toEqual([])
        expect(openNewTabForProfile).toHaveBeenCalledOnce()
    })

    it('asks before connecting where a tabby:// link says', async () => {
        const cancelled = handler(1)
        expect(await cancelled.self.handle(quickConnect(true))).toBe(true)
        expect(cancelled.boxes[0].message).toBe('A tabby:// link wants to open "ssh: evil.example". Continue?')
        expect(cancelled.openNewTabForProfile).not.toHaveBeenCalled()

        const accepted = handler(0)
        await accepted.self.handle(quickConnect(true))
        expect(accepted.openNewTabForProfile).toHaveBeenCalledOnce()
    })
})
