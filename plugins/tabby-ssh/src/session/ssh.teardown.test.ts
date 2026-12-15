import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { Backend, ConfigService, FileProvidersService, HostAppService, LogService, ModalService, NotificationsService, Platform, ProfileStartupService, PromptModal, TranslateService, Version } from 'tabby-core'
import { SecondaryVerificationService } from 'tabby-terminal'
import * as russh from '../russh'
import { AutoPrivateKeyLocator, PortForwardType } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { SSHMultiplexerService } from '../services/sshMultiplexer.service'
import { SSHTabComponent } from '../components/sshTab.component'
import { ForwardedPort } from './forwards'
import { KeyboardInteractivePrompt, SSHSession } from './ssh'

/** A fake server and app around SSHSession.start(), whose steps a test can hold up to destroy the session there */
function create ({ serverMethods = ['password', 'keyboard-interactive'], ...options }: Record<string, any> = {}) {
    const connection = { closed: false, answers: [] as string[], disconnect$: new Subject<void>() }

    const steps: string[] = []
    const holds = new Map<string, { reach: () => void, resumed: Promise<void> }>()
    const at = async <T>(step: string, value?: T): Promise<T> => {
        steps.push(step)
        holds.get(step)?.reach()
        await holds.get(step)?.resumed
        return value as T
    }
    const holdAt = (step: string) => {
        let resume = () => { }
        const resumed = new Promise<void>(resolve => { resume = resolve })
        const reached = new Promise<void>(resolve => holds.set(step, { reach: resolve, resumed }))
        return { reached, resume }
    }

    const disconnect = async () => {
        if (!connection.closed) {
            connection.closed = true
            connection.disconnect$.next()
        }
    }
    const assertOpen = (): undefined => {
        if (connection.closed) {
            throw new Error('client not found')
        }
    }
    const authenticated = () => Object.assign(Object.create(russh.AuthenticatedSSHClient.prototype), {
        disconnect$: connection.disconnect$,
        tcpChannelOpen$: new Subject(),
        x11ChannelOpen$: new Subject(),
        agentChannelOpen$: new Subject(),
        disconnect,
        openTCPForwardChannel: async () => {
            throw new Error('administratively prohibited')
        },
    })
    const client = Object.assign(Object.create(russh.SSHClient.prototype), {
        disconnect$: connection.disconnect$,
        banner$: new Subject(),
        disconnect,
        authenticateNone: async () => ({ remainingMethods: serverMethods }),
        // The plugin forgets a client once it has disconnected
        authenticateWithPassword: async (_user: string, password: string) => assertOpen() ?? at('send the password', password === 'right' ? authenticated() : { remainingMethods: [] }),
        startKeyboardInteractiveAuthentication: async () => assertOpen() ?? at('ask for prompts', {
            state: 'infoRequest', name: '', instructions: '', prompts: () => [{ prompt: 'Password: ', echo: false }],
        }),
        continueKeyboardInteractiveAuthentication: async (answers: string[]) => {
            assertOpen()
            connection.answers.push(...answers)
            return answers[0] === 'right' ? authenticated() : { state: 'failure', remainingMethods: [] }
        },
    })

    vi.spyOn(russh.SshTransport, 'newSocket').mockImplementation(() => at('create the transport', {} as russh.SshTransport))
    vi.spyOn(russh.SSHClient, 'connect').mockImplementation(async (_transport, verifyHostKey) => {
        await at('receive the host key')
        if (!await verifyHostKey({ algorithm: () => 'ssh-ed25519', fingerprint: () => 'SHA256:test', bytes: () => new Uint8Array(1) } as any)) {
            throw new Error('UnknownKey')
        }
        return at('connect', client)
    })
    vi.spyOn(ForwardedPort.prototype, 'startLocalListener').mockImplementation(() => at('forward a port'))

    let sessionsCreated = 0
    const services = new Map<any, any>([
        [LogService, { create: () => {
            sessionsCreated++
            return { info: () => null, warn: () => null, error: () => null, debug: () => null }
        } }],
        [ConfigService, { store: { ssh: { verifyHostKeys: true } } }],
        [HostAppService, { platform: Platform.Linux }],
        [FileProvidersService, { retrieveFile: () => at('read a private key', new Uint8Array(1)) }],
        [ModalService, { open: (component: unknown) => ({
            result: at(component === PromptModal ? 'open a prompt' : 'ask about the host key', component === PromptModal ? { value: 'right' } : true),
        }) }],
        [PasswordStorageService, {
            loadPassword: () => at('load the password', null),
            savePassword: () => at('save the password'),
            deletePassword: () => at('delete the password'),
        }],
        [SecondaryVerificationService, new SecondaryVerificationService(
            { store: { secondaryVerification: { rules: [] } } } as any, { isEnabled: () => false } as any, {} as any, {} as any,
        )],
        [SSHKnownHostsService, { getFor: () => null }],
        [TranslateService, { instant: (x: string) => x }],
        [NotificationsService, { error: () => null }],
        [Backend, {}],
    ])
    const injector = {
        get: (token: unknown) => services.get(token),
        getAll: (token: unknown) => token === AutoPrivateKeyLocator ? [] : [],
    } as any
    const profile = { type: 'ssh', name: 'test', options: {
        host: 'test.invalid', port: 22, user: 'test', auth: 'password', privateKeys: [], algorithms: {},
        forwardedPorts: [{ type: PortForwardType.Local, host: '127.0.0.1', port: 8000, targetAddress: '127.0.0.1', targetPort: 80 }],
        ...options,
    } } as any
    const newSession = () => {
        const session = new SSHSession(injector, profile)
        session.keyboardInteractivePrompt$.subscribe(() => void at('show a keyboard-interactive prompt'))
        return session
    }
    return { newSession, injector, profile, connection, steps, holdAt, sessionsCreated: () => sessionsCreated }
}

const destroyedError = /SSH session was destroyed while connecting/

const tick = () => new Promise(resolve => setTimeout(resolve))

/** The error start() fails with, or null once it succeeds */
const failure = (promise: Promise<void>) => promise.then(() => null, (e: Error) => e.message)

afterEach(() => {
    vi.restoreAllMocks()
})

describe('SSHSession teardown while connecting', () => {
    it('connects, forwards the ports and opens', async () => {
        const { newSession, connection, steps } = create({ password: 'right' })
        const session = newSession()
        await session.start()
        await tick()
        expect(steps.at(-1)).toBe('forward a port')
        expect(session.open).toBe(true)
        expect(session.isReusable).toBe(true)
        expect(connection.closed).toBe(false)
    })

    it.each([
        ['read a private key', { auth: 'publicKey', privateKeys: ['key'] }],
        ['create the transport', {}],
        ['receive the host key', {}],
        ['ask about the host key', {}],
        ['connect', {}],
        ['open a prompt', { user: '' }],
        ['load the password', {}],
        ['send the password', { password: 'right', serverMethods: ['password'] }],
        ['send the password', { password: 'wrong', serverMethods: ['password'] }],
        ['ask for prompts', { auth: 'keyboardInteractive' }],
        ['show a keyboard-interactive prompt', { auth: 'keyboardInteractive' }],
    ] as [string, Record<string, any>][])('goes no further when destroyed at: %s %j', async (step, options) => {
        const { newSession, connection, steps, holdAt } = create(options)
        const session = newSession()
        const hold = holdAt(step)
        const started = failure(session.start())
        const expected = destroyedError
        await hold.reached
        await tick()
        const stepsBefore = [...steps]
        const destroying = session.destroy()
        hold.resume()
        expect(await started).toMatch(expected)
        await destroying
        await tick()
        expect(session.open).toBe(false)
        expect(session.isReusable).toBe(false)
        expect(connection.closed).toBe(steps.includes('connect'))
        expect(connection.answers).toEqual([])
        // A connection being made can still complete, but nothing may come of it (no saved or deleted password)
        expect(steps.filter(x => x !== 'connect')).toEqual(stepsBefore.filter(x => x !== 'connect'))
    })

    it('goes no further when destroyed at the password prompt', async () => {
        // Only `password` offered, so the prompt-password method is reached
        const { newSession, connection, steps, holdAt } = create({ serverMethods: ['password'] })
        const session = newSession()
        const hold = holdAt('open a prompt')
        const started = failure(session.start())
        const expected = destroyedError
        await hold.reached
        const destroying = session.destroy()
        hold.resume()
        expect(await started).toMatch(expected)
        await destroying
        expect(connection.closed).toBe(true)
        expect(steps.at(-1)).toBe('open a prompt')
    })

    it('reports a server that hangs up on a login attempt as a rejection', async () => {
        const { newSession, connection, steps, holdAt } = create({ password: 'wrong', serverMethods: ['password'] })
        const session = newSession()
        const hold = holdAt('send the password')
        const started = failure(session.start())
        const expected = /Authentication rejected/
        await hold.reached
        connection.disconnect$.next()
        // The session then destroys itself from a timer, which can run before the attempt returns
        await new Promise(resolve => setTimeout(resolve, 10))
        hold.resume()
        expect(await started).toMatch(expected)
        expect(steps.at(-1)).toBe('delete the password')
        expect(session.open).toBe(false)
    })

    it('disconnects when destroyed after a keyboard-interactive login', async () => {
        const { newSession, connection } = create({ auth: 'keyboardInteractive' })
        const session = newSession()
        session.keyboardInteractivePrompt$.subscribe((prompt: KeyboardInteractivePrompt) => {
            prompt.responses[0] = 'right'
            prompt.respond()
        })
        await session.start()
        expect(session.open).toBe(true)
        await session.destroy()
        expect(connection.closed).toBe(true)
    })

    it('fails at once when started after destroy()', async () => {
        const { newSession, steps } = create({ auth: 'publicKey', privateKeys: ['key'] })
        const session = newSession()
        await session.destroy()
        await expect(session.start()).rejects.toThrow(destroyedError)
        expect(steps).toEqual([])
    })

    it('ignores a second destroy()', async () => {
        const { newSession, connection } = create({ password: 'right' })
        const session = newSession()
        await session.start()
        let destroyed = 0, disconnected = 0
        session.willDestroy$.subscribe(() => destroyed++)
        connection.disconnect$.subscribe(() => disconnected++)
        await session.destroy()
        // Otherwise a second disconnect would go unnoticed
        connection.closed = false
        await session.destroy()
        expect(destroyed).toBe(1)
        expect(disconnected).toBe(1)
    })

    it('the multiplexer does not keep a destroyed session', async () => {
        const multiplexer = newMultiplexer({ getConfigProxyForProfile: (value: any) => value })

        const connecting = create({ password: 'right' })
        const orphan = connecting.newSession()
        const hold = connecting.holdAt('connect')
        const started = orphan.start().catch(() => null)
        await hold.reached
        await orphan.destroy()
        hold.resume()
        await started
        await multiplexer.addSession(orphan)
        expect(await multiplexer.getSession(connecting.profile)).toBeNull()

        // Even one that still claims to be reusable: its willDestroy$ completed before addSession subscribed
        const willDestroy = new Subject<void>()
        willDestroy.next()
        willDestroy.complete()
        await multiplexer.addSession({ profile: connecting.profile, isReusable: true, willDestroy$: willDestroy } as any)
        expect(await multiplexer.getSession(connecting.profile)).toBeNull()
    })
})

function newMultiplexer (profilesService: unknown, startup = new ProfileStartupService({} as any)) {
    return new SSHMultiplexerService(profilesService as any, startup, new TranslateService())
}

/** A tab with just what connecting touches (the constructor needs the whole app) */
function createTab (env: ReturnType<typeof create>) {
    const tab = Object.create(SSHTabComponent.prototype) as SSHTabComponent
    const destroyed = new Subject<void>()
    Object.assign(tab, {
        destroyed,
        injector: env.injector,
        profile: env.profile,
        sshState: new Version('ssh-tab-test'),
        _reconnectDialogMessage: null,
        reconnectOffered: false,
        isDisconnectedByHand: false,
        session: null,
        frontend: { input$: new Subject(), focus: () => null },
        translate: { instant: (s: string) => s },
        notifications: { error: () => null },
        sshMultiplexer: newMultiplexer({ getConfigProxyForProfile: (value: any) => value }),
        write: () => null,
        startSpinner: () => null,
        stopSpinner: () => null,
        attachSessionHandler: () => null,
    })
    const close = () => {
        (tab as any).frontend = undefined
        destroyed.next()
        destroyed.complete()
    }
    return { tab, close }
}

describe('SSHTabComponent closed while connecting', () => {
    it('destroys the session it is still connecting, and does not try again', async () => {
        const env = create({ password: 'right' })
        const { tab, close } = createTab(env)
        const hold = env.holdAt('connect')
        const initialized = tab.initializeSession()
        await hold.reached
        close()
        hold.resume()
        await initialized
        await tick()
        expect(env.connection.closed).toBe(true)
        expect(env.sessionsCreated()).toBe(1)
        expect(tab.reconnectDialogMessage).toBeNull()
    })

    it('never connects when closed before its session starts', async () => {
        const env = create({ password: 'right' })
        const { tab, close } = createTab(env)
        const initialized = tab.initializeSession()
        close()
        await initialized
        expect(env.steps).toEqual([])
    })

    it('leaves a connected session to the tabs that share it', async () => {
        const env = create({ password: 'right' })
        const { tab, close } = createTab(env)
        const session = await tab.setupOneSession(env.injector, env.profile)
        close()
        expect(session.open).toBe(true)
    })
})

describe('SSHTabComponent jump hosts', () => {
    it('reports a port forward the jump host refuses on a fresh connection', async () => {
        const env = create({ password: 'right', jumpHost: 'jump' })
        const { tab } = createTab(env)
        const error = vi.fn()
        const profilesService = {
            getProfiles: async () => [{ ...env.profile, id: 'jump', name: 'Jump', options: { ...env.profile.options, jumpHost: undefined } }],
            getConfigProxyForProfile: (value: any) => value,
        }
        Object.assign(tab, {
            notifications: { error },
            profilesService,
            sshMultiplexer: newMultiplexer(profilesService),
        })
        await expect(tab.setupOneSession(env.injector, env.profile)).rejects.toThrow(/administratively prohibited/)
        expect(error).toHaveBeenCalledWith('Could not set up port forward on {host}', expect.stringMatching(/administratively prohibited/))
    })

    it('says it waits for a jump host another tab is connecting', async () => {
        const env = create({ password: 'right', jumpHost: 'jump' })
        const { tab } = createTab(env)
        const profilesService = {
            getProfiles: async () => [{ ...env.profile, id: 'jump', name: 'Jump', options: { ...env.profile.options, jumpHost: undefined } }],
            getConfigProxyForProfile: (value: any) => value,
        }
        const startup = new ProfileStartupService({} as any)
        const write = vi.fn(), startSpinner = vi.fn(), stopSpinner = vi.fn()
        Object.assign(tab, { write, startSpinner, stopSpinner, sshMultiplexer: newMultiplexer(profilesService, startup) })
        const jumpTab = startup.begin('jump')
        const connecting = tab.setupOneSession(env.injector, env.profile).catch(e => e)
        await vi.waitFor(() => expect(startSpinner).toHaveBeenCalledWith('Waiting for jump host {name}'))
        expect(write).toHaveBeenCalledWith(expect.stringContaining('Waiting for jump host {name}'))
        expect(env.steps).toEqual([])
        jumpTab.fail(new Error('Authentication failed'))
        expect((await connecting).message).toBe('The jump host Jump did not connect: Authentication failed')
        expect(stopSpinner).toHaveBeenCalled()
        expect(env.steps).toEqual([])
    })
})
