import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { Backend, ConfigService, FileProvidersService, HostAppService, LogService, ModalService, NotificationsService, Platform, TranslateService } from 'tabby-core'
import * as russh from '../russh'
import { AutoPrivateKeyLocator } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { SocksProxyCredentials } from './socksProxyAuth'
import { SSHSession } from './ssh'

/** Password storage and prompts as plain records: `stored` is the keychain or vault */
function fakes ({ stored = null as string|null, answers = [] as ({ value: string, remember: boolean }|null)[] } = {}) {
    const state = { stored, prompts: [] as string[] }
    const passwordStorage = {
        loadSocksProxyPassword: vi.fn(async () => state.stored),
        saveSocksProxyPassword: vi.fn(async (_profile: unknown, password: string) => { state.stored = password }),
        deleteSocksProxyPassword: vi.fn(async () => { state.stored = null }),
    }
    const modals = {
        open: vi.fn((_component: unknown, props: { prompt: string }) => {
            state.prompts.push(props.prompt)
            const answer = answers.shift() ?? null
            return { result: answer ? Promise.resolve(answer) : Promise.reject(new Error('dismissed')) }
        }),
    }
    return { state, passwordStorage, modals }
}

const profile = (options: Record<string, unknown> = {}) => ({
    type: 'ssh', name: 'test', options: {
        host: 'target.invalid', port: 22, user: 'test', auth: 'password', privateKeys: [], algorithms: {}, forwardedPorts: [],
        socksProxyHost: 'proxy.invalid', socksProxyPort: 1080, socksProxyUser: 'alice', ...options,
    },
}) as any

afterEach(() => {
    vi.restoreAllMocks()
})

describe('SocksProxyCredentials', () => {
    it('uses the stored password without asking', async () => {
        const { state, passwordStorage, modals } = fakes({ stored: 'saved' })
        const creds = new SocksProxyCredentials(profile(), passwordStorage as any, modals as any)
        expect(await creds.get()).toEqual({ username: 'alice', password: 'saved' })
        expect(state.prompts).toEqual([])
    })

    it('asks when nothing is stored and saves a remembered password only once accepted', async () => {
        const { state, passwordStorage, modals } = fakes({ answers: [{ value: 'typed', remember: true }] })
        const creds = new SocksProxyCredentials(profile(), passwordStorage as any, modals as any)
        expect(await creds.get()).toEqual({ username: 'alice', password: 'typed' })
        expect(state.prompts).toEqual(['SOCKS proxy password for alice@proxy.invalid:1080'])
        expect(state.stored).toBeNull()
        await creds.accepted()
        expect(state.stored).toBe('typed')
    })

    it('does not save a password the user chose not to remember', async () => {
        const { state, passwordStorage, modals } = fakes({ answers: [{ value: 'typed', remember: false }] })
        const creds = new SocksProxyCredentials(profile(), passwordStorage as any, modals as any)
        await creds.get()
        await creds.accepted()
        expect(state.stored).toBeNull()
        expect(passwordStorage.saveSocksProxyPassword).not.toHaveBeenCalled()
    })

    it('forgets a rejected password and asks again', async () => {
        const { state, passwordStorage, modals } = fakes({ stored: 'stale', answers: [{ value: 'fresh', remember: true }] })
        const creds = new SocksProxyCredentials(profile(), passwordStorage as any, modals as any)
        expect((await creds.get())?.password).toBe('stale')
        await creds.rejected()
        expect(state.stored).toBeNull()
        expect((await creds.get({ prompt: true }))?.password).toBe('fresh')
        await creds.accepted()
        expect(state.stored).toBe('fresh')
    })

    it('fails when the prompt is dismissed, and needs nothing without a username', async () => {
        const { passwordStorage, modals } = fakes()
        await expect(new SocksProxyCredentials(profile(), passwordStorage as any, modals as any).get()).rejects.toThrow(/cancelled/)
        expect(await new SocksProxyCredentials(profile({ socksProxyUser: null }), passwordStorage as any, modals as any).get()).toBeNull()
        expect(passwordStorage.loadSocksProxyPassword).toHaveBeenCalledTimes(1)
    })
})

describe('SSHSession through a SOCKS proxy with a password', () => {
    /** start() against a proxy that takes only `right`; the SSH login itself needs no password */
    function create (fake: ReturnType<typeof fakes>, sshProfile = profile()) {
        const authenticated = Object.assign(Object.create(russh.AuthenticatedSSHClient.prototype), {
            disconnect$: new Subject(), tcpChannelOpen$: new Subject(), x11ChannelOpen$: new Subject(), agentChannelOpen$: new Subject(),
            disconnect: async () => null,
        })
        const client = Object.assign(Object.create(russh.SSHClient.prototype), {
            disconnect$: new Subject(), banner$: new Subject(), disconnect: async () => null,
            authenticateNone: async () => authenticated,
        })
        const transports: (russh.SocksProxyAuth|undefined)[] = []
        vi.spyOn(russh.SshTransport, 'newSocksProxy').mockImplementation(async (proxyHost, proxyPort, targetHost, targetPort, auth) => {
            expect([proxyHost, proxyPort, targetHost, targetPort]).toEqual(['proxy.invalid', 1080, 'target.invalid', 22])
            transports.push(auth)
            return { auth } as any
        })
        vi.spyOn(russh.SSHClient, 'connect').mockImplementation(async (transport: any) => {
            if (transport.auth?.password !== 'right') {
                throw Object.assign(new Error('SOCKS proxy: username or password rejected'), { kind: 'proxyAuth' })
            }
            return client
        })
        const services = new Map<any, any>([
            [LogService, { create: () => ({ info: () => null, warn: () => null, error: () => null, debug: () => null }) }],
            [ConfigService, { store: { ssh: { verifyHostKeys: true } } }],
            [HostAppService, { platform: Platform.Linux }],
            [FileProvidersService, {}],
            [ModalService, fake.modals],
            [PasswordStorageService, {
                ...fake.passwordStorage,
                loadPassword: async () => null,
                savePassword: async () => null,
                deletePassword: async () => null,
                loadOtpSecret: async () => null,
            }],
            [SSHKnownHostsService, { getFor: () => null }],
            [TranslateService, { instant: (x: string) => x }],
            [NotificationsService, { error: () => null }],
            [Backend, {}],
        ])
        const injector = {
            get: (token: unknown) => services.get(token),
            getAll: (token: unknown) => token === AutoPrivateKeyLocator ? [] : [],
        } as any
        return { session: new SSHSession(injector, { ...sshProfile, options: { ...sshProfile.options, auth: 'password' } }), transports }
    }

    it('replaces a rejected stored password with a prompted one and saves it once the proxy takes it', async () => {
        const fake = fakes({ stored: 'stale', answers: [{ value: 'right', remember: true }] })
        const { session, transports } = create(fake)
        await session.start()
        expect(transports.map(x => x?.password)).toEqual(['stale', 'right'])
        expect(fake.state.prompts).toHaveLength(1)
        expect(fake.state.stored).toBe('right')
        expect(session.open).toBe(true)
        await session.destroy()
    })

    it('gives up after three rejected attempts and keeps nothing', async () => {
        const fake = fakes({ answers: [1, 2, 3].map(() => ({ value: 'wrong', remember: true })) })
        const { session, transports } = create(fake)
        await expect(session.start()).rejects.toMatchObject({ kind: 'proxyAuth' })
        expect(transports).toHaveLength(3)
        expect(fake.state.stored).toBeNull()
        await session.destroy()
    })

    it('connects without credentials when the profile has no SOCKS username', async () => {
        const fake = fakes()
        const { session, transports } = create(fake, profile({ socksProxyUser: null }))
        await expect(session.start()).rejects.toMatchObject({ kind: 'proxyAuth' })
        expect(transports).toEqual([undefined])
        expect(fake.state.prompts).toEqual([])
        await session.destroy()
    })
})
