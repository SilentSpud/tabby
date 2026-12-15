import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEffect, createRoot, flush } from 'solid-js'
import { Subject } from 'rxjs'

vi.mock('../../host', () => ({
    SSHTabComponent: class {},
    PortForwardType: { Local: 'Local', Remote: 'Remote', Dynamic: 'Dynamic' },
    SSHTunnelSessionsService: class {},
}))

import { SSHTabComponent } from '../../host'
import { ActiveSessionsModel, POLL_MS, TUNNEL_LOSS_GRACE_MS, tunnelUrl } from './activeSessions'

const translate = { instant: (s: string, p?: Record<string, unknown>) => p ? `${s} ${JSON.stringify(p)}` : s } as any

function sshTab (profileId: string, name: string, forwards: any[] = []): any {
    return Object.assign(new (SSHTabComponent as any)(), {
        profile: { id: profileId, name },
        session: {},
        sshSession: { open: true, forwardedPorts: forwards, removePortForward: vi.fn(async () => undefined) },
        title: name,
        customTitle: '',
    })
}

const local = (port: number, description = '') => ({ type: 'Local', host: '127.0.0.1', port, targetAddress: 'localhost', targetPort: port, description })

function setup (tabs: any[] = [], blocks: Partial<Record<'showActiveSessions'|'showTunnels', boolean>> = {}) {
    const app = {
        tabs,
        activeTab: null as any,
        tabsChanged$: new Subject<void>(),
        tabOpened$: new Subject<void>(),
        tabClosed$: new Subject<void>(),
        tabRemoved$: new Subject<void>(),
        activeTabChange$: new Subject<void>(),
    }
    const visibility = { hidden: false, changed: new Subject<boolean>() }
    const ping = { intervalMs: 0, poll: vi.fn(), state: () => 'unknown', latencyMs: () => null, $quiet: (fn: () => void) => fn() }
    const transfers = { setCurrentSession: vi.fn() }
    const notices = { notice: vi.fn() }
    const settings = { showActiveSessions: blocks.showActiveSessions ?? true, showTunnels: blocks.showTunnels ?? true }
    const options = { openTunnels: vi.fn(), openProfilesChanged: vi.fn(), tabsChanged: vi.fn() }
    const injector = { get: () => null }
    const model = new ActiveSessionsModel(
        app as any, { openExternal: vi.fn() } as any, injector as any, ping as any, transfers as any,
        visibility as any, notices as any, translate, settings as any, options,
    )
    return { model, app, visibility, ping, transfers, notices, settings, options }
}

/** Runs `read` in an effect and counts how often it re-runs */
function watch (read: () => unknown): { runs: () => number, dispose: () => void } {
    let runs = 0
    const dispose = createRoot(dispose => {
        createEffect(read, () => {
            runs++
        })
        return dispose
    })
    flush()
    return { runs: () => runs, dispose }
}

afterEach(() => {
    vi.useRealTimers()
})

describe('ActiveSessionsModel', () => {
    it('lists live SSH tabs, their tunnels and the profile statuses', () => {
        const web = sshTab('p-web', 'web-1', [local(8080, 'App')])
        const { model } = setup([web])
        model.refresh()
        expect(model.activeSessions.peek().map(s => s.name)).toEqual(['web-1'])
        expect(model.statusOf({ id: 'p-web' } as any)).toBe('connected')
        expect(model.tunnelCount({ id: 'p-web' } as any)).toBe(1)
        expect(model.activeTunnels.peek()[0]).toMatchObject({ label: 'App', url: 'http://127.0.0.1:8080', state: 'live', sessionName: 'web-1' })
        expect(model.isTunnelLive(local(8080) as any, 'p-web')).toBe(true)
    })

    it('marks a tab whose session ended as an error, and drops its row', () => {
        const web = sshTab('p-web', 'web-1')
        web.session = null
        const { model } = setup([web])
        model.refresh()
        expect(model.statusOf({ id: 'p-web' } as any)).toBe('error')
        expect(model.activeSessions.peek()).toEqual([])
    })

    it('keeps every field, and notifies nothing, on a pass that finds nothing new', () => {
        const { model } = setup([sshTab('p-web', 'web-1', [local(8080)])])
        model.refresh()
        const fields = () => [model.activeSessions.peek(), model.activeTunnels.peek(), model.profileStatuses.peek(), model.tunnelCounts.peek()]
        const before = fields()
        const session = model.activeSessions.peek()[0]
        const watched = watch(() => [
            model.activeSessions(), model.activeTunnels(), model.profileStatuses(), model.tunnelCounts(),
            model.sessionUptime(session),
        ])
        model.refresh()
        flush()
        fields().forEach((field, i) => expect(field).toBe(before[i]))
        expect(watched.runs()).toBe(1)
        watched.dispose()
    })

    it('reports a change of the open profiles only when the set moves', () => {
        const tabs = [sshTab('p-web', 'web-1')]
        const { model, options } = setup(tabs)
        model.refresh()
        model.refresh()
        expect(options.openProfilesChanged).toHaveBeenCalledTimes(1)
        tabs[0].session = null
        model.refresh()
        expect(options.openProfilesChanged).toHaveBeenCalledTimes(1)
        tabs.push(sshTab('p-db', 'db-1'))
        model.refresh()
        expect(options.openProfilesChanged).toHaveBeenCalledTimes(2)
    })

    it('shows a dead session\'s tunnels as waiting, then forgets them after the grace period', () => {
        vi.useFakeTimers()
        const web = sshTab('p-web', 'web-1', [local(8080)])
        const { model } = setup([web])
        model.refresh()
        web.sshSession.open = false
        model.refresh()
        expect(model.activeTunnels.peek().map(t => t.state)).toEqual(['waiting'])
        expect(model.activeTunnels.peek()[0].url).toBeNull()
        vi.advanceTimersByTime(TUNNEL_LOSS_GRACE_MS + 1)
        model.refresh()
        expect(model.activeTunnels.peek()).toEqual([])
    })

    it('shows a forward a reconnection did not remount as lost', () => {
        const web = sshTab('p-web', 'web-1', [local(8080), local(9090)])
        const { model } = setup([web])
        model.refresh()
        web.sshSession.open = false
        model.refresh()
        web.sshSession = { open: true, forwardedPorts: [local(8080)] }
        model.refresh()
        expect(model.activeTunnels.peek().map(t => [t.detail, t.state])).toEqual([
            ['L 127.0.0.1:8080 → localhost:8080', 'live'],
            ['L 127.0.0.1:9090 → localhost:9090', 'lost'],
        ])
    })

    it('dismounts a local forward a second session mounted again, once', () => {
        const first = sshTab('p-web', 'web-1', [local(8080)])
        const second = sshTab('p-web', 'web-2', [local(8080)])
        second.customTitle = 'web-2'
        const { model, notices } = setup([first, second])
        model.refresh()
        model.refresh()
        expect(second.sshSession.removePortForward).toHaveBeenCalledTimes(1)
        expect(notices.notice).toHaveBeenCalledTimes(1)
        expect(model.activeTunnels.peek()).toHaveLength(1)
    })

    it('collects nothing, and pings nothing, with both blocks off', () => {
        const { model, ping } = setup([sshTab('p-web', 'web-1', [local(8080)])], { showActiveSessions: false, showTunnels: false })
        model.refresh()
        expect(model.activeSessions.peek()).toEqual([])
        expect(model.activeTunnels.peek()).toEqual([])
        expect(model.statusOf({ id: 'p-web' } as any)).toBe('connected')
        expect(ping.poll).not.toHaveBeenCalled()
    })

    it('polls while shown, and only re-reads the tabs while hidden once shown again', () => {
        vi.useFakeTimers()
        const tabs: any[] = []
        const { model, visibility, options } = setup(tabs)
        model.start()
        visibility.hidden = true
        tabs.push(sshTab('p-web', 'web-1'))
        vi.advanceTimersByTime(POLL_MS)
        expect(model.activeSessions.peek()).toEqual([])
        visibility.hidden = false
        visibility.changed.next(false)
        expect(model.activeSessions.peek()).toHaveLength(1)
        expect(options.tabsChanged).not.toHaveBeenCalled()
        model.dispose()
    })

    it('freezes a session\'s tooltip while it is hovered', () => {
        const web = sshTab('p-web', 'web-1')
        const { model } = setup([web])
        model.refresh()
        const session = model.activeSessions.peek()[0]
        model.onSessionHover(session, true)
        const frozen = model.sessionTooltip(session)
        web.profile.name = 'renamed'
        model.refresh()
        expect(model.sessionTooltip(session)).toBe(frozen)
        model.onSessionHover(session, false)
        expect(model.sessionTooltip(model.activeSessions.peek()[0])).toContain('renamed')
    })
})

describe('tunnelUrl', () => {
    it('opens only a local forward, through loopback for 0.0.0.0', () => {
        expect(tunnelUrl({ type: 'Local', host: '0.0.0.0', port: 443, targetAddress: 'x', targetPort: 443 } as any)).toBe('https://127.0.0.1:443')
        expect(tunnelUrl({ type: 'Remote', host: '127.0.0.1', port: 80, targetAddress: 'x', targetPort: 80 } as any)).toBeNull()
    })
})
