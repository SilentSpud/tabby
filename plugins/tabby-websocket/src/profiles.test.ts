import { describe, expect, it, vi } from 'vitest'
import type { ConfigService, TranslateService } from 'tabby-core'
import type { WebSocketProfile } from './api'
import type { WebSocketCredentialService } from './credentials'
import { WebSocketProfilesService } from './profiles'

const profile = (id: string, url: string) => ({ id, type: 'websocket', name: id, options: { url } }) as WebSocketProfile

function setup (profiles: WebSocketProfile[]) {
    const config = { store: { profiles } }
    const credentials = { delete: vi.fn(async () => undefined) }
    const service = new WebSocketProfilesService(
        {} as TranslateService,
        credentials as unknown as WebSocketCredentialService,
        config as unknown as ConfigService,
    )
    // As ProfilesService does: the provider hears first, then the profile leaves the config
    const remove = (...gone: WebSocketProfile[]) => {
        for (const p of gone) {
            service.deleteProfile(p)
        }
        config.store.profiles = config.store.profiles.filter(p => !gone.includes(p))
    }
    return { credentials, remove }
}

const flush = () => new Promise(resolve => setTimeout(resolve))

describe('deleting a WebSocket profile', () => {
    it('keeps a credential another profile still uses', async () => {
        const a = profile('a', 'wss://h/t?x=1')
        const { credentials, remove } = setup([a, profile('b', 'wss://h/t?x=2')])
        remove(a)
        await flush()
        expect(credentials.delete).not.toHaveBeenCalled()
    })

    it('deletes the credential with its last profile', async () => {
        const a = profile('a', 'wss://h/t')
        const b = profile('b', 'wss://h/t')
        const { credentials, remove } = setup([a, b, profile('c', 'wss://other/t')])
        remove(a, b)
        await flush()
        expect(credentials.delete).toHaveBeenCalledWith('wss://h/t')
    })
})
