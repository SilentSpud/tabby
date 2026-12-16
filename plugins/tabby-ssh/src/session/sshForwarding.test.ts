import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import * as russh from '../russh'
import { PortForwardType } from '../api'
import { SSHTabComponent } from '../components/sshTab.component'
import { ForwardedPort } from './forwards'
import { SSHForwarding, SSHForwardingHost } from './sshForwarding'
import { SSHSession } from './ssh'

const { connects } = vi.hoisted(() => ({ connects: [] as [string, number][] }))

vi.mock('../net', async importOriginal => ({
    ...await importOriginal<typeof import('../net')>(),
    Socket: class {
        connect (port: number, host: string) { connects.push([host, port]) }
        on () { /* events unused */ }
    },
}))
vi.mock('./socketChannel', () => ({ bridgeSocketToChannel: vi.fn() }))

const forward = (port = 1000, extra: Partial<ForwardedPort> = {}): ForwardedPort => Object.assign(new ForwardedPort(), {
    type: PortForwardType.Local, host: '127.0.0.1', port, targetAddress: 'localhost', targetPort: 22, description: '', ...extra,
})
const profile = (...forwardedPorts: object[]) => ({ options: { forwardedPorts } }) as any
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
const deniedError = () => Object.assign(new Error('Request denied'), { kind: 'requestDenied' })

/** An authenticated client with `methods` */
const client = (methods: Record<string, unknown> = {}) => Object.assign(Object.create(russh.AuthenticatedSSHClient.prototype), methods)

function create (host: Partial<SSHForwardingHost> = {}) {
    const errors: unknown[][] = []
    const messages: string[] = []
    const fullHost = {
        ssh: client(),
        open: true,
        agentForward: false,
        willDestroy$: new Subject<void>(),
        isWeb: false,
        logger: logger(),
        config: { store: { ssh: {} } },
        backend: {},
        notifications: { error: (...args: unknown[]) => errors.push(args) },
        translate: { instant: (x: string) => x },
        emitServiceMessage: (m: string) => messages.push(m),
        getAgentConnectionSpec: async () => null,
        ...host,
    } as unknown as SSHForwardingHost
    return { forwarding: new SSHForwarding(fullHost), host: fullHost, errors, messages }
}

/** An SSHForwarding whose addPortForward only records the forward */
function applying () {
    const f = create()
    const calls: ForwardedPort[] = []
    const add = vi.spyOn(f.forwarding, 'addPortForward').mockImplementation(async fw => {
        calls.push(fw)
        f.forwarding.forwardedPorts.push(fw)
    })
    return { ...f, calls, add }
}

afterEach(() => {
    vi.restoreAllMocks()
    connects.length = 0
})

describe('SSHForwarding profile forwards', () => {
    it('gives a reused connection the forwards it lacks and keeps the ones it has', async () => {
        const f = applying()
        await f.forwarding.applyProfilePortForwards(profile(forward()))
        await f.forwarding.applyProfilePortForwards(profile(forward(2000)))
        await f.forwarding.applyProfilePortForwards(profile())
        expect(f.forwarding.forwardedPorts.map(x => x.port)).toEqual([1000, 2000])
    })

    it('does not forward active forwards or duplicate entries again, whatever their description', async () => {
        const f = applying()
        f.forwarding.forwardedPorts.push(forward(1000, { description: 'Manual' }))
        await f.forwarding.applyProfilePortForwards(profile(forward(1000, { description: 'Profile' }), forward(2000), forward(2000)))
        expect(f.calls.map(x => x.port)).toEqual([2000])
    })

    it('treats a different target on the same port as a different tunnel', async () => {
        const f = applying()
        f.forwarding.forwardedPorts.push(forward())
        await f.forwarding.applyProfilePortForwards(profile(forward(1000, { targetPort: 2222 })))
        expect(f.calls).toHaveLength(1)
    })

    it('matches dynamic forwards without their unused target', async () => {
        const f = applying()
        f.forwarding.forwardedPorts.push(forward(1080, { type: PortForwardType.Dynamic, targetPort: 80 }))
        await f.forwarding.applyProfilePortForwards(profile(forward(1080, { type: PortForwardType.Dynamic, targetPort: 443 })))
        expect(f.calls).toHaveLength(0)
    })

    it('matches an omitted bind host to the default one', async () => {
        const f = applying()
        f.forwarding.forwardedPorts.push(forward())
        const { host: _host, ...config } = { ...forward() }
        await f.forwarding.applyProfilePortForwards(profile(config))
        expect(f.calls).toHaveLength(0)
    })

    it('lets concurrent tabs share one in-flight forward and both wait for it', async () => {
        const f = applying()
        let release = () => { /* set below */ }
        const gate = new Promise<void>(resolve => { release = resolve })
        f.add.mockImplementation(async fw => {
            f.calls.push(fw)
            await gate
            f.forwarding.forwardedPorts.push(fw)
        })
        let secondDone = false
        const first = f.forwarding.applyProfilePortForwards(profile(forward()))
        const second = f.forwarding.applyProfilePortForwards(profile(forward())).then(() => { secondDone = true })
        await Promise.resolve()
        expect(f.calls).toHaveLength(1)
        expect(secondDone).toBe(false)
        release()
        await Promise.all([first, second])
        expect(f.forwarding.forwardedPorts).toHaveLength(1)
    })

    it('reports a failed forward once and lets it be retried', async () => {
        const f = applying()
        f.add.mockRejectedValueOnce(new Error('Address in use'))
        await Promise.all([
            f.forwarding.applyProfilePortForwards(profile(forward())),
            f.forwarding.applyProfilePortForwards(profile(forward())),
        ])
        expect(f.errors).toEqual([['Failed to forward port {fw}', 'Error: Address in use']])
        await f.forwarding.applyProfilePortForwards(profile(forward()))
        expect(f.forwarding.forwardedPorts).toHaveLength(1)
    })

    it('forwards nothing in the browser build', async () => {
        const f = applying()
        ;(f.host as { isWeb: boolean }).isWeb = true
        await f.forwarding.applyProfilePortForwards(profile(forward()))
        expect(f.calls).toHaveLength(0)
    })
})

describe('SSHForwarding forwards', () => {
    it('stops and drops a local bind that completes after the session closed', async () => {
        const f = create()
        let bound = () => { /* set below */ }
        const listening = new Promise<void>(resolve => { bound = resolve })
        const fw = forward()
        vi.spyOn(fw, 'startLocalListener').mockReturnValue(listening)
        const stop = vi.spyOn(fw, 'stopLocalListener').mockImplementation(() => undefined)
        const adding = f.forwarding.addPortForward(fw)
        ;(f.host as { open: boolean }).open = false
        bound()
        await expect(adding).rejects.toThrow(/Connection closed before the port forward was ready/)
        expect(stop).toHaveBeenCalledTimes(1)
        expect(f.forwarding.forwardedPorts).toHaveLength(0)
    })

    it('cancels and drops a remote forward granted after the session closed', async () => {
        let granted = () => { /* set below */ }
        const granting = new Promise<void>(resolve => { granted = resolve })
        const stopForwardingTCPPort = vi.fn(async () => { throw new Error('gone') })
        const f = create({ ssh: client({ forwardTCPPort: () => granting, stopForwardingTCPPort }) })
        const adding = f.forwarding.addPortForward(forward(2000, { type: PortForwardType.Remote }))
        ;(f.host as { open: boolean }).open = false
        granted()
        await expect(adding).rejects.toThrow(/Connection closed before the port forward was ready/)
        expect(stopForwardingTCPPort).toHaveBeenCalledWith('127.0.0.1', 2000)
        expect(f.forwarding.forwardedPorts).toHaveLength(0)
    })

    it('retries a remote forward while the server denies the port', async () => {
        let attempts = 0
        const ssh = client({ forwardTCPPort: async () => { if (++attempts < 3) { throw deniedError() } return 2000 } })
        await create({ ssh }).forwarding.requestRemoteForward(ssh, forward(2000, { type: PortForwardType.Remote }), 3, 0)
        expect(attempts).toBe(3)
    })

    it('gives up on a remote forward after the last denial, and does not retry other errors', async () => {
        let attempts = 0
        const denied = client({ forwardTCPPort: async () => { attempts++; throw deniedError() } })
        await expect(create({ ssh: denied }).forwarding.requestRemoteForward(denied, forward(2000, { type: PortForwardType.Remote }), 3, 0)).rejects.toThrow(/Request denied/)
        expect(attempts).toBe(3)

        attempts = 0
        const broken = client({ forwardTCPPort: async () => { attempts++; throw new Error('RequestDenied') } })
        await expect(create({ ssh: broken }).forwarding.requestRemoteForward(broken, forward(2000, { type: PortForwardType.Remote }), 3, 0)).rejects.toThrow()
        expect(attempts).toBe(1)
    })
})

describe('SSHForwarding server-opened channels', () => {
    function serve (host: Partial<SSHForwardingHost> = {}) {
        const f = create(host)
        const channels = { tcp: new Subject<any>(), x11: new Subject<any>(), agent: new Subject<any>() }
        const closed: unknown[] = []
        const bridged: unknown[][] = []
        const ssh = client({
            bridgeChannel: async (id: unknown, target: unknown) => { bridged.push([id, target]) },
            tcpChannelOpen$: channels.tcp,
            x11ChannelOpen$: channels.x11,
            agentChannelOpen$: channels.agent,
            activateChannel: async (id: unknown) => ({ close: async () => { closed.push(id) } }),
        })
        f.forwarding.handleServerChannels(ssh)
        const settle = () => new Promise(resolve => setTimeout(resolve))
        return { ...f, channels, closed, bridged, settle }
    }

    it('lets a forwarded-tcpip channel reach a remote forward only, never a local one', async () => {
        const s = serve()
        s.forwarding.forwardedPorts.push(
            forward(1000, { targetAddress: '192.168.1.10', targetPort: 445 }),
            forward(2000, { type: PortForwardType.Remote, targetAddress: 'localhost', targetPort: 8080 }),
        )
        const event = (port: number) => ({ channel: port, clientAddress: 'evil', clientPort: 1, targetAddress: '127.0.0.1', targetPort: port })

        s.channels.tcp.next(event(1000))
        await s.settle()
        expect(connects).toEqual([])
        expect(s.closed).toEqual([1000])
        expect(s.messages.join('\n')).toMatch(/Rejected incoming forwarded connection/)

        s.channels.tcp.next(event(2000))
        await s.settle()
        expect(connects).toEqual([['localhost', 8080]])
        expect(s.closed).toEqual([1000])
    })

    it('rejects an agent channel when agent forwarding is off', async () => {
        const getAgentConnectionSpec = vi.fn(async () => null)
        const s = serve({ getAgentConnectionSpec })
        s.channels.agent.next('agent')
        await s.settle()
        expect(s.closed).toEqual(['agent'])
        expect(getAgentConnectionSpec).not.toHaveBeenCalled()
    })

    it('hands an agent channel to the native bridge, which closes it after the remote EOF', async () => {
        const agent = { kind: 'unix-socket', path: '/tmp/agent.sock' } as const
        const s = serve({ agentForward: true, getAgentConnectionSpec: async () => agent })
        s.channels.agent.next('agent')
        await s.settle()
        expect(s.bridged).toEqual([['agent', { kind: 'agent', agent }]])
        expect(s.closed).toEqual([])
    })
})

/** A session past start(), with only what destroy() touches (the constructor needs the whole app) */
function destroyable (ssh: Record<string, unknown>) {
    const events: string[] = []
    const session = Object.create(SSHSession.prototype) as SSHSession
    const willDestroy = new Subject<void>()
    willDestroy.subscribe(() => events.push('willDestroy'))
    Object.assign(session, {
        ssh: client(ssh), open: true, destroyed: false, previouslyDisconnected: false,
        logger: logger(), willDestroy, serviceMessage: new Subject<string>(),
    })
    return { session, events }
}

describe('SSHSession destroy', () => {
    it('cancels remote forwards before disconnecting', async () => {
        const { session, events } = destroyable({
            stopForwardingTCPPort: async (_host: string, port: number) => { events.push(`cancel ${port}`) },
            disconnect: async () => { events.push('disconnect') },
        })
        session.forwardedPorts = [
            forward(1000),
            forward(2000, { type: PortForwardType.Remote }),
            forward(3000, { type: PortForwardType.Remote }),
        ]
        await session.destroy()
        expect(events).toEqual(['willDestroy', 'cancel 2000', 'cancel 3000', 'disconnect'])
    })

    it('disconnects even when a cancel fails or never answers', async () => {
        const cancel = SSHForwarding.prototype.cancelRemoteForwards
        vi.spyOn(SSHForwarding.prototype, 'cancelRemoteForwards').mockImplementation(function (this: SSHForwarding) {
            return cancel.call(this, 10)
        })
        const { session, events } = destroyable({
            stopForwardingTCPPort: (_host: string, port: number) => port === 2000
                ? Promise.reject(new Error('denied'))
                : new Promise(() => { /* half-dead connection */ }),
            disconnect: async () => { events.push('disconnect') },
        })
        session.forwardedPorts = [forward(2000, { type: PortForwardType.Remote }), forward(3000, { type: PortForwardType.Remote })]
        await session.destroy()
        expect(events).toEqual(['willDestroy', 'disconnect'])
    })

    it('sends nothing after the server disconnected', async () => {
        const stopForwardingTCPPort = vi.fn(async () => undefined)
        const disconnect = vi.fn(async () => undefined)
        const { session } = destroyable({ stopForwardingTCPPort, disconnect })
        ;(session as any).previouslyDisconnected = true
        session.forwardedPorts = [forward(2000, { type: PortForwardType.Remote })]
        await session.destroy()
        expect(stopForwardingTCPPort).not.toHaveBeenCalled()
        expect(disconnect).not.toHaveBeenCalled()
    })
})

describe('SSHTabComponent on a reused connection', () => {
    it('applies the tab profile forwards without waiting for them', async () => {
        const applyProfilePortForwards = vi.fn(() => new Promise<void>(() => { /* slow bind */ }))
        const session = { open: true, applyProfilePortForwards }
        const tab = Object.create(SSHTabComponent.prototype) as SSHTabComponent
        Object.assign(tab, {
            sshMultiplexer: { prepareSession: async () => ({ session, reused: true }) },
            attachSSHSessionHandlers () { /* stub */ },
        })
        const tabProfile = { options: { reuseSession: true, forwardedPorts: [forward()] } } as any
        expect(await tab.setupOneSession({} as any, tabProfile)).toBe(session)
        expect(applyProfilePortForwards).toHaveBeenCalledWith(tabProfile)
    })
})
