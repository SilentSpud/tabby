import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { KeyboardInteractivePrompt } from '../session/ssh'
import { SSHTunnelSessionsService } from './sshTunnelSessions.service'

/** Stands in for SSHSession: the service only starts, references and destroys it */
class FakeSession {
    open = false
    refs = 0
    willDestroy$ = new Subject<void>()
    keyboardInteractivePrompt$ = new Subject<KeyboardInteractivePrompt>()
    forwardedPorts = []
    start = vi.fn(async () => { this.open = true })
    constructor (public profile: any) { }
    ref () { this.refs++ }
    isUsedOnlyBy (count: number) { return this.refs === count }
    async destroy () {
        this.open = false
        this.willDestroy$.next()
        this.willDestroy$.complete()
    }
}

const profile = (id = 'p-tunnels', jumpHost: string|null = null): any => ({
    id, name: id, type: 'ssh', options: { host: `${id}.invalid`, port: 22, user: 'test', proxyOnly: true, reuseSession: true, jumpHost },
})

function create ({ answer = 0 } = {}) {
    const created: FakeSession[] = []
    const prepared: [string, boolean][] = []
    const multiplexer = {
        prepareSession: vi.fn(async (_injector: unknown, p: any, options: any) => {
            prepared.push([p.id, options.multiplex])
            if (p.options.jumpHost) {
                await options.connectJumpHost(profile(p.options.jumpHost), options.multiplex)
            }
            const session = new FakeSession(p)
            created.push(session)
            return { session, reused: false }
        }),
        addSession: vi.fn(async (_session: FakeSession) => undefined),
        startSession: vi.fn(async (session: FakeSession) => {
            await session.start()
            await multiplexer.addSession(session)
        }),
    }
    const modalRefs: { props: any, closed: boolean, close: () => void, result: Promise<void> }[] = []
    const modals = {
        open: vi.fn((_component: unknown, props: any) => {
            const ref = { props, closed: false, result: new Promise<void>(() => null), close: () => { ref.closed = true } }
            modalRefs.push(ref)
            return ref
        }),
    }
    const notifications = { info: vi.fn(), error: vi.fn(), notice: vi.fn() }
    const platform = { showMessageBox: vi.fn(async () => ({ response: answer })) }
    const translate = { instant: (text: string, params?: Record<string, unknown>) => text.replace(/\{(\w+)\}/g, (_, k) => String(params?.[k])) }
    const reconnect = { notifyRunningChanged: vi.fn() }
    const service = new SSHTunnelSessionsService({} as any, multiplexer as any, modals as any, notifications as any, platform as any, translate as any, reconnect as any)
    const changes = vi.fn()
    service.changed$.subscribe(changes)
    return { service, created, prepared, multiplexer, modalRefs, notifications, platform, changes, reconnect }
}

describe('SSHTunnelSessionsService', () => {
    it('connects a fresh connection, holds it and shares it with tabs that jump through it', async () => {
        const env = create()
        await env.service.start(profile())
        const [session] = env.created
        expect(env.prepared).toEqual([['p-tunnels', false]])
        expect(session.start).toHaveBeenCalledOnce()
        expect(session.refs).toBe(1)
        expect(env.multiplexer.addSession).toHaveBeenCalledWith(session)
        expect(env.service.forProfile('p-tunnels')).toMatchObject({ state: 'connected', ssh: session })
        expect(env.changes).toHaveBeenCalledTimes(2)
        // So the connection is reopened at the next start when its profile asks for it
        expect(env.reconnect.notifyRunningChanged).toHaveBeenCalledTimes(2)
    })

    it('lets the jump host chain reuse a multiplexed connection', async () => {
        const env = create()
        await env.service.start(profile('p-tunnels', 'p-jump'))
        expect(env.prepared).toEqual([['p-tunnels', false], ['p-jump', true]])
    })

    it('starts a profile once while it is connecting or connected', async () => {
        const env = create()
        await Promise.all([env.service.start(profile()), env.service.start(profile())])
        await env.service.start(profile())
        expect(env.created).toHaveLength(1)
        expect(env.service.sessions).toHaveLength(1)
        expect(env.notifications.info).toHaveBeenCalledWith('p-tunnels is already connected')
    })

    it('reports a failed connection and forgets it', async () => {
        const env = create()
        env.multiplexer.prepareSession.mockRejectedValueOnce(new Error('Connection refused'))
        await env.service.start(profile())
        expect(env.notifications.error).toHaveBeenCalledWith('Could not connect to p-tunnels', 'Connection refused')
        expect(env.service.sessions).toHaveLength(0)
    })

    it('reports a dropped connection, but not one the user stopped', async () => {
        const env = create()
        await env.service.start(profile('a'))
        await env.service.start(profile('b'))
        await env.created[0].destroy()
        expect(env.notifications.info).toHaveBeenCalledWith('a disconnected')
        await env.service.stop('b')
        expect(env.notifications.info).toHaveBeenCalledTimes(1)
        expect(env.service.sessions).toHaveLength(0)
    })

    it('asks before closing a connection others go through', async () => {
        const env = create({ answer: 1 })
        await env.service.start(profile())
        const [session] = env.created
        session.ref()
        await env.service.stop('p-tunnels')
        expect(env.platform.showMessageBox).toHaveBeenCalledOnce()
        expect(session.open).toBe(true)

        env.platform.showMessageBox.mockResolvedValueOnce({ response: 0 })
        await env.service.stop('p-tunnels')
        expect(session.open).toBe(false)
        expect(env.service.sessions).toHaveLength(0)
    })

    it('stops without asking when only it holds the connection', async () => {
        const env = create()
        await env.service.start(profile())
        await env.service.stop('p-tunnels')
        expect(env.platform.showMessageBox).not.toHaveBeenCalled()
        expect(env.created[0].open).toBe(false)
    })

    it('drops a connection stopped while it was still connecting', async () => {
        const env = create()
        let finish = () => { }
        env.multiplexer.prepareSession.mockImplementationOnce(async (_injector: unknown, p: any) => {
            const session = new FakeSession(p)
            session.start = vi.fn(() => new Promise<void>(resolve => { finish = () => { session.open = true; resolve() } }))
            env.created.push(session)
            return { session, reused: false }
        })
        const starting = env.service.start(profile())
        await vi.waitFor(() => expect(env.created).toHaveLength(1))
        await env.service.stop('p-tunnels')
        finish()
        await starting
        expect(env.created[0].open).toBe(false)
        expect(env.service.sessions).toHaveLength(0)
        expect(env.notifications.error).not.toHaveBeenCalled()
    })

    it('asks keyboard-interactive questions in a modal it closes when the prompt ends', async () => {
        const env = create()
        await env.service.start(profile())
        const prompt = new KeyboardInteractivePrompt('', '', [{ prompt: 'Code: ', echo: true }])
        env.created[0].keyboardInteractivePrompt$.next(prompt)
        expect(env.modalRefs).toHaveLength(1)
        expect(env.modalRefs[0].props.prompt).toBe(prompt)
        prompt.reject()
        await vi.waitFor(() => expect(env.modalRefs[0].closed).toBe(true))
    })
})
