import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { ProfileStartupService, TranslateService } from 'tabby-core'

vi.mock('../russh', () => ({ AuthenticatedSSHClient: class { } }))
vi.mock('../session/ssh', async () => {
    const russh = await import('../russh')
    /** Stands in for SSHSession: starts when its profile's gate opens */
    class FakeSession {
        static gates = new Map<string, Promise<void>>()
        static started: string[] = []
        open = false
        isReusable = true
        refs = 0
        jumpChannel: unknown = null
        willDestroy$ = new Subject<void>()
        ssh = Object.assign(new (russh.AuthenticatedSSHClient as any)(), { openTCPForwardChannel: async () => 'channel' })
        constructor (_injector: unknown, public profile: any) { }
        ref () { this.refs++ }
        unref () { this.refs-- }
        async start () {
            await FakeSession.gates.get(this.profile.id)
            this.open = true
            FakeSession.started.push(this.profile.id)
        }
        async destroy () {
            this.open = false
            this.willDestroy$.next()
            this.willDestroy$.complete()
        }
    }
    return { SSHSession: FakeSession }
})

const { SSHMultiplexerService, JUMP_HOST_WAIT_TIMEOUT } = await import('./sshMultiplexer.service')
const { SSHSession } = await import('../session/ssh') as any

const profile = (id: string, jumpHost: string|null = null): any => ({
    id, name: id.toUpperCase(), type: 'ssh', options: { host: `${id}.invalid`, port: 22, user: 'test', reuseSession: true, jumpHost },
})

function deferred () {
    let resolve!: () => void, reject!: (error: Error) => void
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
    promise.catch(() => null)
    return { promise, resolve, reject }
}

function create (profiles: any[]) {
    const profilesService = { getProfiles: async () => profiles, getConfigProxyForProfile: (value: any) => value }
    const startup = new ProfileStartupService({ getAll: () => [] } as any)
    const multiplexer = new SSHMultiplexerService(profilesService as any, startup, new TranslateService())
    const waitedFor: string[] = []
    const opened: string[] = []
    /** Connects like a tab: through the jump hosts, reusing their connections when it can */
    const connect = async (p: any, multiplex = true): Promise<any> => {
        const prepared = await multiplexer.prepareSession(null as any, p, {
            multiplex,
            connectJumpHost: (jump, jumpMultiplex) => connect(jump, jumpMultiplex),
            onWaitingForJumpHost: jump => waitedFor.push(jump.id),
        })
        if (!prepared.reused) {
            opened.push(p.id)
            await multiplexer.startSession(prepared.session)
        }
        return prepared.session
    }
    return { multiplexer, startup, connect, waitedFor, opened }
}

afterEach(() => {
    SSHSession.gates.clear()
    SSHSession.started = []
    vi.useRealTimers()
})

describe('SSHMultiplexerService jump host ordering', () => {
    it('makes a session wait for its jump host starting elsewhere, then reuses that connection', async () => {
        const env = create([profile('jump'), profile('db', 'jump')])
        const gate = deferred()
        SSHSession.gates.set('jump', gate.promise)
        const jumpTab = env.connect(profile('jump'))
        await vi.waitFor(() => expect(env.startup.isPending('jump')).toBe(true))
        const dbTab = env.connect(profile('db', 'jump'))
        await vi.waitFor(() => expect(env.waitedFor).toEqual(['jump']))
        expect(env.opened).toEqual(['jump'])

        gate.resolve()
        const [jump, db] = await Promise.all([jumpTab, dbTab])
        // One connection to the jump host, shared by the dependent session
        expect(env.opened).toEqual(['jump', 'db'])
        expect(SSHSession.started).toEqual(['jump', 'db'])
        expect(jump.refs).toBe(1)
        expect(db.jumpChannel).toBe('channel')
    })

    it('waits for a jump host announced in the same batch before it begins', async () => {
        const env = create([profile('jump'), profile('db', 'jump')])
        env.startup.expect(['jump'])
        const dbTab = env.connect(profile('db', 'jump'))
        await vi.waitFor(() => expect(env.waitedFor).toEqual(['jump']))
        await env.connect(profile('jump'))
        await dbTab
        expect(env.opened).toEqual(['jump', 'db'])
    })

    it('starts sessions without a jump host in parallel', async () => {
        const env = create([profile('a'), profile('b')])
        const gate = deferred()
        SSHSession.gates.set('a', gate.promise)
        const a = env.connect(profile('a'))
        await env.connect(profile('b'))
        expect(SSHSession.started).toEqual(['b'])
        gate.resolve()
        await a
        expect(env.waitedFor).toEqual([])
    })

    it('fails the dependent session when its jump host fails', async () => {
        const env = create([profile('jump'), profile('db', 'jump')])
        const gate = deferred()
        SSHSession.gates.set('jump', gate.promise)
        const jumpTab = env.connect(profile('jump')).catch(e => e)
        await vi.waitFor(() => expect(env.startup.isPending('jump')).toBe(true))
        const dbTab = env.connect(profile('db', 'jump')).catch(e => e)
        await vi.waitFor(() => expect(env.waitedFor).toEqual(['jump']))
        gate.reject(new Error('Authentication failed'))
        expect((await jumpTab).message).toBe('Authentication failed')
        expect((await dbTab).message).toBe('The jump host JUMP did not connect: Authentication failed')
        expect(env.opened).toEqual(['jump'])
    })

    it('fails the dependent session when its jump host is closed while connecting', async () => {
        const env = create([profile('jump'), profile('db', 'jump')])
        const { session: jump } = await env.multiplexer.prepareSession(null as any, profile('jump'), { multiplex: true, connectJumpHost: vi.fn() })
        const dbTab = env.connect(profile('db', 'jump')).catch(e => e)
        await vi.waitFor(() => expect(env.waitedFor).toEqual(['jump']))
        await jump.destroy()
        expect((await dbTab).message).toBe('The jump host JUMP did not connect: The connection was closed')
    })

    it('gives up waiting after the timeout', async () => {
        vi.useFakeTimers()
        const env = create([profile('jump'), profile('db', 'jump')])
        SSHSession.gates.set('jump', new Promise(() => null))
        void env.connect(profile('jump'))
        await vi.advanceTimersByTimeAsync(0)
        const dbTab = env.connect(profile('db', 'jump')).catch(e => e)
        await vi.advanceTimersByTimeAsync(JUMP_HOST_WAIT_TIMEOUT)
        expect((await dbTab).message).toBe('Gave up waiting for the jump host JUMP after 120 seconds')
    })

    it('reports jump hosts that loop instead of waiting forever', async () => {
        const env = create([profile('a', 'b'), profile('b', 'a')])
        const results = await Promise.all([env.connect(profile('a', 'b')), env.connect(profile('b', 'a'))].map(x => x.catch(e => e)))
        expect(results.map(x => x.message)).toEqual([
            'The jump hosts go round in a loop: A → B → A',
            'The jump hosts go round in a loop: B → A → B',
        ])
        expect(env.opened).toEqual([])
        expect(env.startup.isPending('a') || env.startup.isPending('b')).toBe(false)
    })

    it('starts a chain in order and opens each connection once', async () => {
        const env = create([profile('a'), profile('b', 'a'), profile('c', 'b')])
        const gate = deferred()
        SSHSession.gates.set('a', gate.promise)
        env.startup.expect(['a', 'b'])
        // Recovered in the "wrong" order: the end of the chain first
        const tabs = [env.connect(profile('c', 'b')), env.connect(profile('b', 'a')), env.connect(profile('a'))]
        await vi.waitFor(() => expect(env.waitedFor).toEqual(expect.arrayContaining(['a', 'b'])))
        gate.resolve()
        await Promise.all(tabs)
        expect(SSHSession.started).toEqual(['a', 'b', 'c'])
        expect(env.opened.sort()).toEqual(['a', 'b', 'c'])
    })
})
