import { describe, expect, it, vi } from 'vitest'
import { ConfigSyncApi, ConfigSyncHTTPError, syncTokenAccount } from './configSyncApi'

function setup ({ host = 'https://sync.example', token = null as string|null, brokenKeychain = false } = {}) {
    const items = new Map<string, string>()
    const requests: any[] = []
    let status = 200
    const config = { store: { configSync: { host, token } }, save: vi.fn(async () => undefined) }
    const backend = {
        keychain: {
            get: vi.fn(async (service: string, account: string) => items.get(`${service}/${account}`) ?? null),
            set: async (service: string, account: string, password: string) => {
                if (brokenKeychain) {
                    throw new Error('locked')
                }
                items.set(`${service}/${account}`, password)
            },
            delete: async (service: string, account: string) => items.delete(`${service}/${account}`),
        },
        http: {
            request: async (options: any) => {
                requests.push(options)
                return { status, statusText: 'S', headers: {}, body: status === 200 ? '{"id":7}' : '' }
            },
        },
    }
    const logged: unknown[] = []
    const logger = Object.fromEntries(['debug', 'info', 'warn', 'error', 'log'].map(level => [level, (...args: unknown[]) => logged.push(...args)]))
    const keychainUnavailable = vi.fn()
    const api = new ConfigSyncApi({
        config: config as any,
        backend: backend as any,
        platform: { getAppVersion: () => '1.2.3' } as any,
        logger: logger as any,
        available: () => true,
        configDir: async () => '/cfg',
        keychainUnavailable,
    })
    return { api, config, backend, items, requests, logged, keychainUnavailable, setStatus: (s: number) => { status = s } }
}

describe('ConfigSyncApi', () => {
    it('keeps the token in the keychain under the host and config folder', async () => {
        const { api, config, items } = setup()
        await api.setToken('t0k')
        expect([...items]).toEqual([[`tabby-config-sync/${await syncTokenAccount('https://sync.example/', '/cfg')}`, 't0k']])
        expect(config.store.configSync.token).toBeNull()
        expect(api.getToken()).toBe('t0k')
        config.store.configSync.host = 'https://other.example'
        expect(api.getToken()).toBeNull()
    })

    it('keeps the token in the config when the keychain fails', async () => {
        const { api, config, keychainUnavailable } = setup({ brokenKeychain: true })
        await api.setToken('t0k')
        expect(config.store.configSync.token).toBe('t0k')
        expect(keychainUnavailable).toHaveBeenCalledOnce()
    })

    it('reads the keychain again only after the throttle or for another host', async () => {
        const { api, backend, config } = setup()
        await api.refreshToken(true)
        await api.refreshToken()
        expect(backend.keychain.get).toHaveBeenCalledTimes(1)
        config.store.configSync.host = 'https://other.example'
        await api.refreshToken()
        expect(backend.keychain.get).toHaveBeenCalledTimes(2)
    })

    it('moves a token from the config to the keychain without logging it', async () => {
        const { api, config, items, logged } = setup({ token: 's3cret' })
        await api.migrateToken()
        expect(config.store.configSync.token).toBeNull()
        expect([...items.values()]).toEqual(['s3cret'])
        expect(JSON.stringify(logged)).not.toContain('s3cret')
    })

    it('sends the token and the expected revision, and trims the host', async () => {
        const { api, config, requests } = setup({ host: 'https://sync.example/', token: 't0k' })
        expect(await api.updateConfig(7, { content: 'a: 1' }, 'rev')).toEqual({ id: 7 })
        expect(config.store.configSync.host).toBe('https://sync.example')
        expect(requests[0]).toMatchObject({
            method: 'PATCH',
            url: 'https://sync.example/api/1/configs/7',
            headers: { 'Authorization': 'Bearer t0k', 'X-Tabby-Expected-Revision': 'rev' },
        })
        await api.updateSettings(7, [{ path: ['a'], value: 2 }])
        expect(JSON.parse(requests[1].body)).toEqual({ changes: [{ path: ['a'], value: 2 }], last_used_with_version: '1.2.3' })
    })

    it('refuses plain HTTP to another machine', async () => {
        const { api, requests } = setup({ host: 'http://sync.example', token: 't0k' })
        await expect(api.getConfigs()).rejects.toThrow('HTTPS')
        expect(requests).toEqual([])
    })

    it('fails with the status of a non-2xx answer', async () => {
        const { api, setStatus } = setup({ token: 't0k' })
        setStatus(412)
        const error = await api.getConfig(7).catch(e => e)
        expect(error).toBeInstanceOf(ConfigSyncHTTPError)
        expect(error.status).toBe(412)
    })
})
