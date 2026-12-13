import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { Backend, ConfigService, FileProvidersService, HostAppService, LogService, ModalService, NotificationsService, Platform, TranslateService } from 'tabby-core'
import * as russh from '../russh'
import { AutoPrivateKeyLocator, PortForwardType } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { ForwardedPort } from './forwards'
import { SSHSession } from './ssh'

function fakeClient (clientId: number) {
    const client = Object.create(russh.AuthenticatedSSHClient.prototype)
    Object.defineProperty(client, 'clientId', { value: clientId })
    return Object.assign(client, {
        disconnect$: new Subject<void>(),
        tcpChannelOpen$: new Subject(),
        x11ChannelOpen$: new Subject(),
        agentChannelOpen$: new Subject(),
        disconnect: vi.fn(async () => undefined),
        hold: vi.fn(async () => undefined),
        resume: vi.fn(async () => true),
        release: vi.fn(),
    })
}

function create () {
    const notifications = { error: vi.fn() }
    const services = new Map<any, any>([
        [LogService, { create: () => ({ info: () => null, warn: () => null, error: () => null, debug: () => null }) }],
        [ConfigService, { store: { ssh: {} } }],
        [HostAppService, { platform: Platform.Linux }],
        [FileProvidersService, {}],
        [ModalService, {}],
        [PasswordStorageService, {}],
        [SSHKnownHostsService, {}],
        [TranslateService, { instant: (x: string) => x }],
        [NotificationsService, notifications],
        [Backend, {}],
    ])
    const injector = {
        get: (token: unknown) => services.get(token),
        getAll: (token: unknown) => token === AutoPrivateKeyLocator ? [] : [],
    } as any
    const profile = { type: 'ssh', name: 'test', options: { host: 'test.invalid', port: 22, forwardedPorts: [], algorithms: {} } } as any
    const listening = new Set<ForwardedPort>()
    vi.spyOn(ForwardedPort.prototype, 'startLocalListener').mockImplementation(async function (this: ForwardedPort) {
        listening.add(this)
    })
    vi.spyOn(ForwardedPort.prototype, 'stopLocalListener').mockImplementation(function (this: ForwardedPort) {
        listening.delete(this)
    })
    return { session: new SSHSession(injector, profile), listening, notifications }
}

const forward = (type: PortForwardType, port: number) => Object.assign(new ForwardedPort(), {
    type, host: '127.0.0.1', port, targetAddress: 'remote', targetPort: 80, description: '',
})

afterEach(() => {
    vi.restoreAllMocks()
})

describe('SSHSession moving to another window', () => {
    it('hands over its connection: held, then released without disconnecting', async () => {
        const { session, listening } = create()
        const client = fakeClient(4)
        const local = forward(PortForwardType.Local, 8000)
        const remote = forward(PortForwardType.Remote, 9000)
        session.ssh = client
        session.open = true
        session.authUsername = 'me'
        session.forwardedPorts = [local, remote]
        listening.add(local)

        await session.hold()
        expect(client.hold).toHaveBeenCalled()
        expect(listening.has(local)).toBe(false)
        expect(session.getTransferState()).toEqual({
            clientId: 4,
            authUsername: 'me',
            x11Requested: false,
            forwardedPorts: [
                { type: PortForwardType.Local, host: '127.0.0.1', port: 8000, targetAddress: 'remote', targetPort: 80, description: '' },
                { type: PortForwardType.Remote, host: '127.0.0.1', port: 9000, targetAddress: 'remote', targetPort: 80, description: '' },
            ],
        })

        let destroyed = false
        session.willDestroy$.subscribe(() => destroyed = true)
        session.release()
        expect(destroyed).toBe(true)
        expect(session.open).toBe(false)
        expect(session.isReusable).toBe(false)
        expect(client.release).toHaveBeenCalled()
        expect(client.disconnect).not.toHaveBeenCalled()
    })

    it('rebinds its local forwards when the move failed', async () => {
        const { session, listening } = create()
        const client = fakeClient(4)
        const local = forward(PortForwardType.Local, 8000)
        session.ssh = client
        session.open = true
        session.forwardedPorts = [local]
        await session.hold()
        await session.resume()
        expect(client.resume).toHaveBeenCalled()
        expect(listening.has(local)).toBe(true)
        expect(session.forwardedPorts).toEqual([local])
    })

    it('adopts a held connection: remote forwards carry on, local ones bind here', async () => {
        const { session, listening } = create()
        const client = fakeClient(4)
        const adopt = vi.spyOn(russh.AuthenticatedSSHClient, 'adopt').mockResolvedValue(client)
        await session.adopt({
            clientId: 4,
            authUsername: 'me',
            x11Requested: true,
            forwardedPorts: [
                { type: PortForwardType.Local, host: '127.0.0.1', port: 8000, targetAddress: 'remote', targetPort: 80, description: '' },
                { type: PortForwardType.Remote, host: '127.0.0.1', port: 9000, targetAddress: 'local', targetPort: 80, description: '' },
            ],
        })
        expect(adopt).toHaveBeenCalledWith(4)
        expect(session.open).toBe(true)
        expect(session.isReusable).toBe(true)
        expect(session.authUsername).toBe('me')
        expect(session.forwardedPorts.map(fw => fw.port).sort()).toEqual([8000, 9000])
        expect([...listening].map(fw => fw.port)).toEqual([8000])
        expect(session.getTransferState().x11Requested).toBe(true)

        // The server hanging up still ends it
        client.disconnect$.next()
        await new Promise(resolve => setTimeout(resolve))
        expect(session.open).toBe(false)
    })

    it('fails to adopt a connection that closed on the way', async () => {
        const { session } = create()
        vi.spyOn(russh.AuthenticatedSSHClient, 'adopt').mockResolvedValue(null)
        await expect(session.adopt({ clientId: 4, authUsername: null, x11Requested: false, forwardedPorts: [] })).rejects.toThrow(/closed/)
    })
})

describe('SSHTabComponent.prepareTransfer()', () => {
    it('refuses mosh tabs, whose SSH connection is gone', async () => {
        const { SSHTabComponent } = await import('../components/sshTab.component')
        const { SSHMoshSession } = await import('./moshSession')
        const tab = {
            session: Object.create(SSHMoshSession.prototype),
            sshSession: null,
            profile: { options: {} },
            translate: { instant: (x: string) => x },
        }
        await expect(SSHTabComponent.prototype.prepareTransfer.call(tab)).rejects.toThrow('Mosh tabs cannot move to another window yet')
    })
})
