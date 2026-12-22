import * as yaml from 'js-yaml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfigExistsError, ConfigSyncWebDAV, normalizeWebDAVURL, webDAVCredentials, webDAVPasswordAccount } from './configSyncWebDAV'
import { FakeWebDAVServer } from './webdavServer.fake'

const FOLDER = 'https://cloud.example/dav/tabby/'

async function setup ({ url = FOLDER, brokenKeychain = false } = {}) {
    const server = new FakeWebDAVServer()
    const items = new Map<string, string>()
    const config = { store: { configSync: { webdav: { url, username: 'ann' } } }, save: vi.fn() }
    const backend = {
        keychain: {
            get: async (service: string, account: string) => items.get(`${service}/${account}`) ?? null,
            set: async (service: string, account: string, password: string) => {
                if (brokenKeychain) {
                    throw new Error('locked')
                }
                items.set(`${service}/${account}`, password)
            },
            delete: async (service: string, account: string) => items.delete(`${service}/${account}`),
        },
        http: server,
    }
    const logged: unknown[] = []
    const logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map(level => [level, (...args: unknown[]) => logged.push(...args.map(String))]))
    const keychainUnavailable = vi.fn()
    const target = new ConfigSyncWebDAV({
        config: config as any,
        backend: backend as any,
        logger: logger as any,
        available: () => true,
        configDir: async () => '/cfg',
        keychainUnavailable,
    })
    await target.setToken('pw')
    return { target, server, items, config, logged, keychainUnavailable }
}

const status = (promise: Promise<unknown>) => promise.then(() => 'resolved', e => e.status ?? e.message)

afterEach(() => { vi.useRealTimers() })

describe('WebDAV address', () => {
    it('is a folder over HTTP(S), without credentials, query or fragment', () => {
        expect(normalizeWebDAVURL(' https://u:p@cloud.example/dav/tabby?x=1#y')).toBe(FOLDER)
        expect(normalizeWebDAVURL('cloud.example/dav/tabby//')).toBe(FOLDER)
        expect(normalizeWebDAVURL('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/')
        for (const bad of [null, '', 'ftp://cloud.example/', 'https://']) {
            expect(normalizeWebDAVURL(bad)).toBe('')
        }
    })

    it('gives up the credentials typed into it', () => {
        expect(webDAVCredentials('https://ann:p%40ss@cloud.example/')).toEqual({ username: 'ann', password: 'p@ss' })
        expect(webDAVCredentials('ann:pw@cloud.example/')).toEqual({ username: 'ann', password: 'pw' })
        expect(webDAVCredentials('https://cloud.example/')).toEqual({ username: '', password: '' })
    })
})

describe('ConfigSyncWebDAV', () => {
    it('keeps the password in the keychain, per server and user', async () => {
        const { target, items, config } = await setup()
        expect([...items]).toEqual([[`tabby-config-sync/${await webDAVPasswordAccount(FOLDER, 'ann', '/cfg')}`, 'pw']])
        config.store.configSync.webdav.username = 'bob'
        expect(target.getToken()).toBeNull()
        config.store.configSync.webdav.username = 'ann'
        expect(target.getToken()).toBe('pw')
        await target.setToken('')
        expect(items.size).toBe(0)
        expect(target.getToken()).toBeNull()
    })

    it('keeps the password for the session only when the keychain fails, never in the config', async () => {
        const { target, config, keychainUnavailable } = await setup({ brokenKeychain: true })
        expect(keychainUnavailable).toHaveBeenCalledOnce()
        expect(target.getToken()).toBe('pw')
        expect(await target.reloadToken()).toBe('pw')
        expect(JSON.stringify(config.store)).not.toContain('pw')
        config.store.configSync.webdav.url = 'https://other.example/'
        expect(target.getToken()).toBeNull()
    })

    it('refuses plain HTTP to another machine', async () => {
        const { target, server } = await setup({ url: 'http://cloud.example/dav/tabby' })
        await expect(target.getConfigs()).rejects.toThrow('HTTPS')
        expect(server.calls).toEqual([])
    })

    it('sends a user name and password beyond ASCII as UTF-8', async () => {
        const { target, server, config } = await setup()
        config.store.configSync.webdav.username = 'žofie'
        await target.setToken('pä')
        await status(target.getUser())
        const sent = atob(server.calls[0].headers!.Authorization.slice('Basic '.length))
        expect(new TextDecoder().decode(Uint8Array.from(sent, c => c.charCodeAt(0)))).toBe('žofie:pä')
    })

    it('lists the YAML files of the folder', async () => {
        const { target, server } = await setup()
        server.write('My config é.yaml', 'a: 1\n')
        server.write('b.yml', 'a: 1\n')
        server.write('notes.txt', '')
        expect((await target.getConfigs()).map(({ id, name, modified_at, revision }) => ({ id, name, modified_at, revision }))).toEqual([
            { id: 'b.yml', name: 'b', modified_at: '2026-12-01T00:00:02.000Z', revision: '"r2"' },
            { id: 'My config é.yaml', name: 'My config é', modified_at: '2026-12-01T00:00:01.000Z', revision: '"r1"' },
        ])
    })

    it('rejects a wrong password and an address that is no WebDAV folder', async () => {
        const { target, server } = await setup()
        expect(await status(target.getUser())).toBe('resolved')
        server.request = async () => ({ status: 200, statusText: 'OK', headers: {}, body: '<html></html>' })
        await expect(target.getUser()).rejects.toThrow('not a WebDAV folder')
        const other = await setup()
        await other.target.setToken('wrong')
        expect(await status(other.target.getUser())).toBe(401)
    })

    it('polls with the ETag it has', async () => {
        const { target, server } = await setup()
        server.write('a.yaml', 'a: 1\n')
        expect(await target.getConfig('a.yaml')).toMatchObject({ content: 'a: 1\n', revision: '"r1"', unreadable: false })
        expect(await target.getConfig('a.yaml')).toMatchObject({ content: 'a: 1\n', revision: '"r1"' })
        expect(server.of('GET').map(c => c.headers!['If-None-Match'])).toEqual([undefined, '"r1"'])
        server.write('a.yaml', 'a: 2\n')
        expect(await target.getConfig('a.yaml')).toMatchObject({ content: 'a: 2\n', revision: '"r2"' })
    })

    it('marks a file that is no config, and refuses to change its settings', async () => {
        const { target, server } = await setup()
        for (const content of ['', '- list\n', 'a: [\n']) {
            server.write('a.yaml', content)
            expect((await target.getConfig('a.yaml')).unreadable).toBe(true)
            expect(await status(target.updateSettings('a.yaml', [{ path: ['a'], value: 1 }]))).toBe(409)
        }
        server.write('a.yaml', 'encrypted: true\n')
        expect(await status(target.updateSettings('a.yaml', [{ path: ['a'], value: 1 }]))).toBe(409)
        expect(server.of('PUT')).toEqual([])
    })

    it('creates a file without replacing one', async () => {
        const { target, server } = await setup()
        const created = await target.createNewConfig('Work/Home: PC')
        expect(created).toMatchObject({ id: 'Work-Home- PC.yaml', name: 'Work-Home- PC', revision: '"r1"' })
        expect(server.of('PUT')[0].headers).toMatchObject({ 'If-None-Match': '*' })
        await expect(target.createNewConfig('Work/Home: PC')).rejects.toBeInstanceOf(ConfigExistsError)

        // Created by another machine between the check and the write
        server.before = ({ method }) => {
            if (method === 'PUT') {
                server.write('Race.yaml', 'theirs: 1\n')
            }
        }
        await expect(target.createNewConfig('Race')).rejects.toBeInstanceOf(ConfigExistsError)
        expect(server.files.get('Race.yaml')!.content).toBe('theirs: 1\n')
    })

    it('replaces only the revision it expects', async () => {
        const { target, server } = await setup()
        server.write('a.yaml', 'a: 1\n')
        expect(await target.updateConfig('a.yaml', { content: 'a: 2\n' }, '"r1"')).toMatchObject({ content: 'a: 2\n', revision: '"r2"' })
        expect(server.of('PUT')[0].headers).toMatchObject({ 'If-Match': '"r1"' })
        expect(await status(target.updateConfig('a.yaml', { content: 'a: 3\n' }, '"r1"'))).toBe(412)
        expect(server.of('PUT')).toHaveLength(1)

        // Written by another machine between the check and the write
        server.before = ({ method }) => {
            if (method === 'PUT') {
                server.write('a.yaml', 'theirs: 1\n')
            }
        }
        expect(await status(target.updateConfig('a.yaml', { content: 'a: 3\n' }, '"r2"'))).toBe(412)
        expect(server.files.get('a.yaml')!.content).toBe('theirs: 1\n')
    })

    it('notices another machine\'s change on a server that ignores If-Match', async () => {
        const { target, server } = await setup()
        server.conditions = false
        server.write('a.yaml', 'a: 1\n')
        server.write('a.yaml', 'a: 2\n')
        expect(await status(target.updateConfig('a.yaml', { content: 'a: 3\n' }, '"r1"'))).toBe(412)
        expect(server.files.get('a.yaml')!.content).toBe('a: 2\n')
    })

    it('applies settings to the file as it is now, again when it changes meanwhile', async () => {
        const { target, server } = await setup()
        server.write('a.yaml', 'x: 1\n')
        let writes = 1
        server.before = ({ method }) => {
            if (method === 'PUT' && writes-- > 0) {
                server.write('a.yaml', 'x: 1\ntheirs: 2\n')
            }
        }
        const result = await target.updateSettings('a.yaml', [{ path: ['mine'], value: 3 }])
        expect(yaml.load(result.content)).toEqual({ x: 1, theirs: 2, mine: 3 })
        expect(yaml.load(server.files.get('a.yaml')!.content)).toEqual({ x: 1, theirs: 2, mine: 3 })

        // Nothing to change: nothing written
        const puts = server.of('PUT').length
        await target.updateSettings('a.yaml', [{ path: ['mine'], value: 3 }])
        expect(server.of('PUT')).toHaveLength(puts)

        writes = Infinity
        expect(await status(target.updateSettings('a.yaml', [{ path: ['mine'], value: 4 }]))).toBe(412)
        expect(server.of('PUT')).toHaveLength(puts + 5)
    })

    it('reads the file back when the PUT names no ETag', async () => {
        const { target, server } = await setup()
        server.putETag = false
        server.write('a.yaml', 'a: 1\n')
        expect(await target.updateConfig('a.yaml', { content: 'a: 2\n' }, '"r1"')).toMatchObject({ content: 'a: 2\n', revision: '"r2"' })

        // Another machine wrote before it was read back: its copy is not taken for ours
        let put = false
        server.before = ({ method }) => {
            if (put && method === 'GET') {
                server.write('a.yaml', 'theirs: 1\n')
                put = false
            }
            put ||= method === 'PUT'
        }
        expect(await status(target.updateConfig('a.yaml', { content: 'a: 3\n' }, '"r2"'))).toBe(412)
    })

    it('fails when a redirect turned the PUT into a GET', async () => {
        const { target, server } = await setup()
        server.write('a.yaml', 'a: 1\n')
        const { request } = server
        server.request = options => request(options.method === 'PUT' ? { ...options, method: 'GET', headers: { Authorization: server.authorization } } : options)
        await expect(target.updateConfig('a.yaml', { content: 'a: 2\n' }, '"r1"')).rejects.toThrow('did not store')
    })

    it('waits for a weak ETag to turn strong, and gives up on one that doesn\'t', async () => {
        vi.useFakeTimers()
        const { target, server } = await setup()
        server.write('a.yaml', 'a: 1\n')
        let weak = true
        server.wireETag = etag => weak ? `W/${etag}` : etag
        expect((await target.getConfig('a.yaml')).revision).toBe('"r1"')
        setTimeout(() => { weak = false }, 1000)
        const update = target.updateConfig('a.yaml', { content: 'a: 2\n' }, '"r1"')
        await vi.advanceTimersByTimeAsync(1100)
        expect(await update).toMatchObject({ content: 'a: 2\n' })
        expect(server.of('PUT')[0].headers!['If-Match']).toBe('"r1"')

        weak = true
        const refused = expect(target.updateConfig('a.yaml', { content: 'a: 3\n' })).rejects.toThrow('weak ETags')
        await vi.advanceTimersByTimeAsync(1100)
        await refused
        server.wireETag = () => ''
        server.write('a.yaml', 'a: 4\n')
        await expect(target.getConfig('a.yaml')).rejects.toThrow('no ETag')
    })

    it('deletes only config files in the folder', async () => {
        const { target, server } = await setup()
        server.write('a.yaml', 'a: 1\n')
        await target.deleteConfig('a.yaml')
        expect(server.files.size).toBe(0)
        for (const id of [7, '../a.yaml', 'notes.txt', '']) {
            await expect(target.deleteConfig(id)).rejects.toThrow('Not a config file')
        }
        expect(server.of('DELETE')).toHaveLength(1)
    })

    it('logs neither the password nor the config', async () => {
        const { target, server, logged } = await setup()
        server.write('a.yaml', 'secret: hunter2\n')
        await target.updateSettings('a.yaml', [{ path: ['other'], value: 'hunter3' }])
        await target.setToken('wrong-pass')
        await status(target.getConfig('a.yaml'))
        expect(logged.length).toBeGreaterThan(0)
        expect(JSON.stringify(logged)).not.toMatch(/hunter|wrong-pass|Basic/)
    })
})
