import { map, merge, Subscription, timer } from 'rxjs'
import { AppService, BaseTabComponent, Injector, PartialProfile, PlatformService, Profile, SplitTabComponent, TranslateService } from 'tabby-core'
import { ForwardedPortConfig, PortForwardType, SSHTabComponent, SSHTunnelSessionsService } from '../../host'
import type { SSHSession } from '../../host'
import { SidebarPlusNoticesService } from '../../notices.service'
import { PingState, SidebarPlusPingService } from '../../ping.service'
import { focusTab, getAllOpenTabs, isLiveSSHTab, isSSHTab } from '../../tabs'
import { sessionKeyOf, SidebarPlusTransfersService } from '../../transfersRegistry.service'
import { formatTunnel, tunnelKey } from '../../tunnels'
import { SidebarPlusVisibilityService } from '../../visibility.service'
import { SidebarSettings } from './settings'
import { field, sameMap, sameSet } from './state'
import { ActiveSession, ActiveTunnel, ProfileBackedTab, ProfileConnectionStatus, TunnelSessionRow } from './types'
import { formatUptime, formatUptimePrecise } from './uptime'

/** A live forward as the session holds it; the class itself is not exported by tabby-ssh */
type LiveForward = NonNullable<SSHTabComponent['sshSession']>['forwardedPorts'][number]

/** How long a dead session's tunnels stay shown as waiting, for a reconnection to bring them back */
export const TUNNEL_LOSS_GRACE_MS = 60_000

/** How long a forward a reconnection did not remount stays shown as lost */
export const TUNNEL_NOT_RESTORED_MS = 30_000

/** How often the poll looks for sessions that died: nothing emits when one merely drops */
export const POLL_MS = 2000

/** What the tunnel memory keeps per forward, enough to rebuild a row without the dead session */
interface RememberedTunnel {
    key: string
    sessionName: string
    label: string
    detail: string
}

/** Per SSH tab, across the death and revival of its session */
interface TunnelMemoryEntry {
    rows: RememberedTunnel[]
    /** When the session was first seen dead, null while it lives */
    lostAt: number|null
    /** Rows for forwards a revived session did not bring back */
    ghosts: { row: ActiveTunnel, until: number }[]
}

export interface ActiveSessionsOptions {
    /** A tunnels-only row has no tab: it opens the profile's tunnels instead */
    openTunnels: (profile: PartialProfile<Profile>) => void
    /** The set of profiles with an open tab changed (not on a session merely dropping) */
    openProfilesChanged: () => void
    tabsChanged: () => void
}

/**
 * What is open right now: the connection dot of every profile, the active
 * sessions and tunnels blocks, and the tunnel badges.
 *
 * Rebuilt by one pass, run on tab events and on a poll. Every field is
 * replaced only when what it shows changed, so the 2 s poll neither
 * re-renders the sidebar nor recreates rows (which would drop the `:hover`
 * their action buttons live in). Not filtered by workspace: an open session is
 * a fact of the app, and hiding one would lose track of it.
 */
export class ActiveSessionsModel {
    readonly profileStatuses = field(new Map<string, ProfileConnectionStatus>())
    readonly activeSessions = field<ActiveSession[]>([])
    readonly tunnelSessionRows = field<TunnelSessionRow[]>([])
    readonly activeTunnels = field<ActiveTunnel[]>([])
    /** Live forwards per profile, for the tree's chain badge */
    readonly tunnelCounts = field(new Map<string, number>())
    readonly sessionsCollapsed = field(window.localStorage.sidebarPlusActiveSessionsCollapsed === 'true')
    readonly tunnelsCollapsed = field(window.localStorage.sidebarPlusActiveTunnelsCollapsed === 'true')
    /** The tunnel row with its details unfolded, by index */
    readonly expandedTunnelIndex = field<number|null>(null)

    /** Bumped on every tab event, for what reads the open tabs directly */
    private readonly tabs = field(0, () => false)
    /** Each session's uptime as the row shows it, swapped only when a label moves */
    private readonly uptimes = field(new Map<SSHTabComponent, string>(), sameMap)
    /** The hovered row and its frozen tooltip: a `title` rewritten every poll flickers while read */
    private readonly hovered = field<{ tab: SSHTabComponent, tooltip: string }|null>(null)

    /** profileId → keys of the forwards mounted on its live session; only those resist deletion */
    private liveTunnelKeys = new Map<string, Set<string>>()
    /** When each tab was first seen live: Tabby records no session start */
    private sessionOpenedAt = new Map<SSHTabComponent, number>()
    private tunnelMemory = new Map<SSHTabComponent, TunnelMemoryEntry>()
    /** Duplicates already dismounted, so the poll does not dismount (or announce) them twice */
    private dismountedForwards = new WeakSet<LiveForward>()
    private openProfileKey = ''
    /** Last key handed to `transfers.setCurrentSession()`, which re-renders the transfers list */
    private transfersSessionKey: number|null = null
    private subscriptions: Subscription[] = []
    /** Focus moves between the panes of a split emit nothing on AppService */
    private splitFocusSubscription: Subscription|null = null
    private tunnelSessionsCache: SSHTunnelSessionsService|null|undefined

    constructor (
        private app: AppService,
        private platform: PlatformService,
        private injector: Injector,
        private ping: SidebarPlusPingService,
        private transfers: SidebarPlusTransfersService,
        private visibility: SidebarPlusVisibilityService,
        private notices: SidebarPlusNoticesService,
        private translate: TranslateService,
        private settings: SidebarSettings,
        private options: ActiveSessionsOptions,
    ) { }

    /** tabby-ssh's tunnels-only connections; null on a host without them */
    get tunnelSessions (): SSHTunnelSessionsService|null {
        if (this.tunnelSessionsCache === undefined) {
            try {
                const service = SSHTunnelSessionsService ? this.injector.get(SSHTunnelSessionsService) : null
                this.tunnelSessionsCache = service?.changed$ ? service : null
            } catch {
                this.tunnelSessionsCache = null
            }
        }
        return this.tunnelSessionsCache
    }

    start (): void {
        this.refresh()
        const tabEvents$ = merge(
            this.app.tabsChanged$,
            this.app.tabOpened$,
            this.app.tabClosed$,
            this.app.tabRemoved$,
            // The focused-row highlight would otherwise trail a tab switch by a poll
            this.app.activeTabChange$,
            ...this.tunnelSessions ? [this.tunnelSessions.changed$] : [],
        )
        this.subscriptions.push(
            merge(tabEvents$.pipe(map(() => false)), timer(POLL_MS, POLL_MS).pipe(map(() => true))).subscribe(tick => {
                // Paused while hidden: nothing shows, and the latency probe sends real traffic
                if (this.visibility.hidden) {
                    return
                }
                this.refresh()
                if (!tick) {
                    this.tabs.set(0)
                    this.options.tabsChanged()
                }
            }),
            // Back on screen: catch up, the poll skipped its work meanwhile
            this.visibility.changed.subscribe(hidden => {
                if (!hidden) {
                    this.refresh()
                }
            }),
        )
    }

    dispose (): void {
        for (const subscription of this.subscriptions) {
            subscription.unsubscribe()
        }
        this.subscriptions = []
        this.splitFocusSubscription?.unsubscribe()
        this.splitFocusSubscription = null
    }

    refresh (): void {
        this.refreshStatuses()
        this.refreshSessions()
        this.watchSplitFocus()
    }

    statusOf (profile: PartialProfile<Profile>): ProfileConnectionStatus|null {
        return (profile.id && this.profileStatuses().get(profile.id)) || null
    }

    /** Whether a profile has an open tab, live or not */
    isOpen (profileId: string): boolean {
        return this.profileStatuses.peek().has(profileId)
    }

    tunnelCount (profile: PartialProfile<Profile>): number {
        return (profile.id && this.tunnelCounts().get(profile.id)) || 0
    }

    /** Whether Tabby has this configured forward mounted */
    isTunnelLive (forward: ForwardedPortConfig, profileId: string|undefined): boolean {
        return !!profileId && (this.liveTunnelKeys.get(profileId)?.has(tunnelKey(forward)) ?? false)
    }

    /** The live SSH tab of a profile */
    liveTabFor (profile: PartialProfile<Profile>): SSHTabComponent|null {
        this.tabs()
        if (!profile.id) {
            return null
        }
        for (const tab of getAllOpenTabs(this.app)) {
            if (!isSSHTab(tab)) {
                continue
            }
            const backing = tab as unknown as ProfileBackedTab
            if (backing.profile?.id === profile.id && tab.sshSession?.open && backing.session) {
                return tab
            }
        }
        return null
    }

    hasTunnelSession (profileId: string|undefined): boolean {
        this.tabs()
        return !!this.tunnelSessions?.forProfile(profileId)
    }

    async stopTunnelSession (profileId: string): Promise<void> {
        await this.tunnelSessions?.stop(profileId)
    }

    toggleSessions (): void {
        this.setSessionsCollapsed(!this.sessionsCollapsed.peek())
    }

    toggleTunnels (): void {
        this.setTunnelsCollapsed(!this.tunnelsCollapsed.peek())
    }

    setSessionsCollapsed (collapsed: boolean): void {
        this.sessionsCollapsed.set(collapsed)
        window.localStorage.sidebarPlusActiveSessionsCollapsed = collapsed
    }

    setTunnelsCollapsed (collapsed: boolean): void {
        this.tunnelsCollapsed.set(collapsed)
        window.localStorage.sidebarPlusActiveTunnelsCollapsed = collapsed
    }

    setTunnelDetailsOpen (index: number, open: boolean): void {
        const current = this.expandedTunnelIndex.peek()
        this.expandedTunnelIndex.set(open ? index : current === index ? null : current)
    }

    focusSession (session: ActiveSession, event?: MouseEvent): void {
        event?.preventDefault()
        focusTab(this.app, session.tab)
    }

    /** stopPropagation: the row itself folds its details open */
    focusTunnelSession (tunnel: ActiveTunnel, event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        if (tunnel.tab) {
            focusTab(this.app, tunnel.tab)
        } else if (tunnel.profileId) {
            this.openTunnelsOf(tunnel.profileId)
        }
    }

    openTunnelUrl (tunnel: ActiveTunnel, event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        if (tunnel.url) {
            this.platform.openExternal(tunnel.url)
        }
    }

    openTunnelSessionTunnels (row: TunnelSessionRow, event: MouseEvent): void {
        event.preventDefault()
        this.openTunnelsOf(row.profileId)
    }

    private openTunnelsOf (profileId: string): void {
        const profile = this.tunnelSessions?.forProfile(profileId)?.profile
        if (profile) {
            this.options.openTunnels(profile)
        }
    }

    /**
     * The row's one dot. Every row is a live session, so with the probe off it
     * stays green; with it on it says how fast the session answers.
     */
    sessionDotClass (session: ActiveSession): string {
        if (this.ping.intervalMs <= 0) {
            return 'status-dot-connected'
        }
        const state: PingState = this.ping.state(session.tab)
        if (state === 'good') {
            return 'status-dot-connected'
        }
        if (state === 'fair') {
            return 'status-dot-fair'
        }
        if (state === 'poor') {
            return 'status-dot-poor'
        }
        // Not measured, or no answer: the dimmed base style
        return ''
    }

    /** `name | 13 ms | 1m 47s`, frozen while the pointer is on the row */
    sessionTooltip (session: ActiveSession): string {
        const hovered = this.hovered()
        if (hovered?.tab === session.tab) {
            return hovered.tooltip
        }
        return this.buildSessionTooltip(session)
    }

    /** Leaving the row and coming back refreshes the figures, the gesture anyone makes to re-read a tooltip */
    onSessionHover (session: ActiveSession, hovering: boolean): void {
        if (hovering) {
            this.hovered.set({ tab: session.tab, tooltip: this.buildSessionTooltip(session) })
        } else if (this.hovered.peek()?.tab === session.tab) {
            this.hovered.set(null)
        }
    }

    /** Dated from when this sidebar first saw the tab live: a reconnection restarts it */
    sessionUptime (session: ActiveSession): string {
        return this.uptimes().get(session.tab) ?? ''
    }

    private buildSessionTooltip (session: ActiveSession): string {
        // The uptime field moves with the clock, so the tooltip follows it
        this.uptimes()
        const latency = this.ping.latencyMs(session.tab)
        return [
            session.name,
            latency === null ? null : `${latency} ms`,
            formatUptimePrecise(this.uptimeMs(session.tab), this.translate),
        ].filter(Boolean).join(' | ')
    }

    private uptimeMs (tab: SSHTabComponent): number|null {
        const startedAt = this.sessionOpenedAt.get(tab)
        return startedAt === undefined ? null : Date.now() - startedAt
    }

    private refreshStatuses (): void {
        const statuses = new Map<string, ProfileConnectionStatus>()
        for (const tab of getAllOpenTabs(this.app) as unknown as ProfileBackedTab[]) {
            const profileId = tab.profile?.id
            if (!profileId) {
                continue
            }
            if (tab.session) {
                statuses.set(profileId, 'connected')
            } else if (!statuses.has(profileId)) {
                statuses.set(profileId, 'error')
            }
        }
        for (const session of this.tunnelSessions?.sessions ?? []) {
            if (session.profile.id && session.state === 'connected') {
                statuses.set(session.profile.id, 'connected')
            }
        }
        if (!sameMap(this.profileStatuses.peek(), statuses)) {
            this.profileStatuses.set(statuses)
        }
        // A tab opened or closed, not a session dropping: a disconnected tab is still open
        const key = [...statuses.keys()].sort().join('\n')
        if (key !== this.openProfileKey) {
            this.openProfileKey = key
            this.options.openProfilesChanged()
        }
    }

    /** One row per pane: focusing "the tab" of a split holding three sessions would be ambiguous */
    private refreshSessions (): void {
        const wantSessions = this.settings.showActiveSessions
        const wantTunnels = this.settings.showTunnels

        // Before the early return: the transfers list marks other sessions' rows whatever the blocks
        const sessionKey = sessionKeyOf(this.resolveFocusedTab())
        if (sessionKey !== this.transfersSessionKey) {
            this.transfersSessionKey = sessionKey
            this.transfers.setCurrentSession(sessionKey)
        }

        if (!wantSessions && !wantTunnels) {
            // Nothing visible comes out of the scan. Start clean when a block comes back.
            this.activeSessions.set(this.activeSessions.peek().length ? [] : this.activeSessions.peek())
            this.tunnelSessionRows.set(this.tunnelSessionRows.peek().length ? [] : this.tunnelSessionRows.peek())
            this.activeTunnels.set(this.activeTunnels.peek().length ? [] : this.activeTunnels.peek())
            if (this.tunnelCounts.peek().size) {
                this.tunnelCounts.set(new Map())
            }
            this.liveTunnelKeys = new Map()
            // A stale memory would resurrect waiting rows for long-gone sessions
            this.tunnelMemory.clear()
            return
        }

        const focused = this.resolveFocusedTab()
        const sessions: ActiveSession[] = []
        const tunnels: ActiveTunnel[] = []
        const tunnelCounts = new Map<string, number>()
        const liveTunnelKeys = new Map<string, Set<string>>()
        const now = Date.now()
        const openSSHTabs = new Set<SSHTabComponent>()
        // A multiplexed session is shared by several tabs: list its forwards once
        const seenForwards = new Set<LiveForward>()
        // First mounted wins for a local listener, see dismountDuplicate()
        const localOwners = new Map<string, string>()
        const addLiveKey = (profileId: string, key: string) => {
            const keys = liveTunnelKeys.get(profileId) ?? new Set<string>()
            keys.add(key)
            liveTunnelKeys.set(profileId, keys)
        }

        // Tunnels-only connections first: their forwards are their whole purpose,
        // so they keep a local port a tab mounts as well
        const tunnelSessionRows: TunnelSessionRow[] = []
        for (const session of this.tunnelSessions?.sessions ?? []) {
            const profile = session.profile
            if (!profile.id) {
                continue
            }
            const forwards = (session.ssh?.forwardedPorts ?? []) as LiveForward[]
            let mounted = 0
            for (const forward of forwards) {
                if (seenForwards.has(forward)) {
                    continue
                }
                seenForwards.add(forward)
                const key = tunnelKey(forward)
                if (forward.type !== PortForwardType.Remote) {
                    const owner = localOwners.get(key)
                    if (owner !== undefined) {
                        this.dismountDuplicate(session.ssh, forward, owner, profile.name)
                        continue
                    }
                    localOwners.set(key, profile.name)
                }
                mounted++
                addLiveKey(profile.id, key)
                if (wantTunnels) {
                    tunnels.push(liveRow(forward, key, null, profile.id, profile.name))
                }
            }
            tunnelCounts.set(profile.id, (tunnelCounts.get(profile.id) ?? 0) + mounted)
            tunnelSessionRows.push({
                profileId: profile.id,
                name: profile.name,
                icon: profile.icon || 'nf nf-fa-network_wired',
                color: profile.color ?? null,
                connected: session.state === 'connected',
                forwardCount: mounted,
                tooltip: [
                    profile.name,
                    session.state === 'connected' ? this.translate.instant('Tunnels only, no terminal') : this.translate.instant('Connecting...'),
                    ...forwards.map(forward => formatTunnel(forward)),
                ].join('\n'),
            })
        }
        const nextTunnelSessionRows = wantSessions ? tunnelSessionRows : []
        if (JSON.stringify(nextTunnelSessionRows) !== JSON.stringify(this.tunnelSessionRows.peek())) {
            this.tunnelSessionRows.set(nextTunnelSessionRows)
        }

        for (const tab of getAllOpenTabs(this.app)) {
            if (!isSSHTab(tab)) {
                continue
            }
            openSSHTabs.add(tab)
            if (!isLiveSSHTab(tab)) {
                // The tab outlives its transport while a reconnection may come:
                // its tunnels show dimmed rather than vanish during a micro-cut
                if (wantTunnels) {
                    this.pushWaitingTunnels(tab, tunnels, now)
                }
                continue
            }
            const profile = (tab as unknown as ProfileBackedTab).profile
            // The pane's own rename ("Rename pane"), then the split's (the tab header's), as Tabby shows them
            const renamedTitle = tab.customTitle || tab.topmostParent?.customTitle
            const sessionName = renamedTitle || profile?.name || tab.title || this.translate.instant('SSH session')
            // Only with the block on: this list is also what the latency probe pings
            if (wantSessions) {
                sessions.push({
                    tab,
                    name: sessionName,
                    icon: profile?.icon || tab.icon || 'nf nf-fa-terminal',
                    color: profile?.color ?? tab.color ?? null,
                    title: tab.title,
                    focused: tab === focused,
                })
            }
            if (!wantTunnels) {
                continue
            }
            const tabRows: ActiveTunnel[] = []
            for (const forward of tab.sshSession?.forwardedPorts ?? []) {
                if (seenForwards.has(forward)) {
                    continue
                }
                seenForwards.add(forward)
                const key = tunnelKey(forward)
                // Several tabs of one profile each mount its forwards, and Windows lets a
                // second listener bind a local port. Remote forwards listen on their own
                // server, so the same key on two sessions is two tunnels.
                if (forward.type !== PortForwardType.Remote) {
                    const owner = localOwners.get(key)
                    if (owner !== undefined) {
                        this.dismountDuplicate(tab.sshSession, forward, owner, sessionName)
                        continue
                    }
                    localOwners.set(key, sessionName)
                }
                tabRows.push(liveRow(forward, key, tab, null, sessionName))
                if (profile?.id) {
                    tunnelCounts.set(profile.id, (tunnelCounts.get(profile.id) ?? 0) + 1)
                    addLiveKey(profile.id, key)
                }
            }
            tunnels.push(...tabRows)
            this.rememberTunnels(tab, tabRows, tunnels, now)
        }
        // A closed tab is a closed session, not a cut waiting to heal
        for (const tab of [...this.tunnelMemory.keys()]) {
            if (!openSSHTabs.has(tab)) {
                this.tunnelMemory.delete(tab)
            }
        }

        if (!sameTunnels(this.activeTunnels.peek(), tunnels)) {
            this.activeTunnels.set(tunnels)
        }
        if (!sameMap(this.tunnelCounts.peek(), tunnelCounts)) {
            this.tunnelCounts.set(tunnelCounts)
        }
        if (!sameMap(this.liveTunnelKeys, liveTunnelKeys, sameSet)) {
            this.liveTunnelKeys = liveTunnelKeys
        }
        if (!sameSessions(this.activeSessions.peek(), sessions)) {
            this.activeSessions.set(sessions)
        }

        const live = new Set(sessions.map(session => session.tab))
        for (const tab of this.sessionOpenedAt.keys()) {
            if (!live.has(tab)) {
                this.sessionOpenedAt.delete(tab)
            }
        }
        const uptimes = new Map<SSHTabComponent, string>()
        for (const tab of live) {
            if (!this.sessionOpenedAt.has(tab)) {
                this.sessionOpenedAt.set(tab, now)
            }
            uptimes.set(tab, formatUptime(now - this.sessionOpenedAt.get(tab)!, this.translate))
        }
        this.uptimes.set(uptimes)

        // The service decides which sessions are due a probe; it re-renders itself when one answers
        this.ping.$quiet(() => this.ping.poll(sessions.map(session => session.tab)))
    }

    /** The pane the user is looking at: `app.activeTab` is the split, not the session inside it */
    private resolveFocusedTab (): BaseTabComponent|null {
        const active = this.app.activeTab
        return active instanceof SplitTabComponent ? active.getFocusedTab() : active
    }

    /** Re-subscribed on every pass, so switching to another split follows the new one */
    private watchSplitFocus (): void {
        this.splitFocusSubscription?.unsubscribe()
        this.splitFocusSubscription = null
        const active = this.app.activeTab
        if (active instanceof SplitTabComponent) {
            this.splitFocusSubscription = active.focusChanged$.subscribe(() => this.refreshSessions())
        }
    }

    /** The remembered tunnels of a dead tab, dimmed, while the reconnection window lasts */
    private pushWaitingTunnels (tab: SSHTabComponent, into: ActiveTunnel[], now: number): void {
        const entry = this.tunnelMemory.get(tab)
        if (!entry?.rows.length) {
            return
        }
        entry.lostAt ??= now
        if (now - entry.lostAt > TUNNEL_LOSS_GRACE_MS) {
            // Nobody revived it in time: a closure, and its rows go
            this.tunnelMemory.delete(tab)
            return
        }
        for (const row of entry.rows) {
            into.push({
                tab,
                profileId: null,
                sessionName: row.sessionName,
                label: row.label,
                detail: row.detail,
                // A dead listener has no page to open
                url: null,
                state: 'waiting',
                tooltip: tunnelTooltip(row.label, row.detail,
                    this.translate.instant('{detail}: session cut, tunnel waiting to resume', { detail: row.detail })),
                key: row.key,
            })
        }
    }

    /**
     * Updates a live tab's memory, and shows what a revival did not bring back:
     * Tabby only remounts the forwards saved in the profile, so one added on
     * the fly silently disappears with its session.
     */
    private rememberTunnels (tab: SSHTabComponent, live: ActiveTunnel[], into: ActiveTunnel[], now: number): void {
        const previous = this.tunnelMemory.get(tab)
        let ghosts = previous?.ghosts ?? []
        if (previous && previous.lostAt !== null) {
            const liveKeys = new Set(live.map(row => row.key))
            ghosts = previous.rows.filter(row => !liveKeys.has(row.key)).map(row => ({
                row: {
                    tab,
                    profileId: null,
                    sessionName: row.sessionName,
                    label: row.label,
                    detail: row.detail,
                    url: null,
                    state: 'lost' as const,
                    tooltip: tunnelTooltip(row.label, row.detail, this.translate.instant(
                        '{detail}: not restored after the reconnection. Only the tunnels saved in the profile are remounted; a tunnel added on the fly disappears with its session.',
                        { detail: row.detail },
                    )),
                    key: row.key,
                },
                until: now + TUNNEL_NOT_RESTORED_MS,
            }))
        }
        // The same ghost objects every pass, so sameTunnels() keeps the rows
        ghosts = ghosts.filter(ghost => ghost.until > now)
        into.push(...ghosts.map(ghost => ghost.row))
        this.tunnelMemory.set(tab, {
            rows: live.map(row => ({ key: row.key, sessionName: row.sessionName, label: row.label, detail: row.detail })),
            lostAt: null,
            ghosts,
        })
    }

    /** Fire and forget: the poll must not await the network */
    private dismountDuplicate (ssh: SSHSession|null, forward: LiveForward, ownerName: string, sessionName: string): void {
        if (this.dismountedForwards.has(forward)) {
            return
        }
        this.dismountedForwards.add(forward)
        const detail = formatTunnel(forward)
        ssh?.removePortForward(forward).catch(() => {
            // The listener may be gone with its session; the next poll re-reads reality
        })
        this.notices.notice(
            this.translate.instant('Tunnel {detail} already mounted by {owner}: duplicate dismounted ({session})', { detail, owner: ownerName, session: sessionName }),
        )
    }
}

/** Tunnels written on the profile, mounted or not, for the dimmed badge */
export function configuredTunnelCount (profile: PartialProfile<Profile>): number {
    return (profile.options as { forwardedPorts?: ForwardedPortConfig[] }|undefined)?.forwardedPorts?.length ?? 0
}

/**
 * The address a Local forward can be opened at. Remote listens on the far end
 * and Dynamic is a SOCKS proxy; `0.0.0.0` is reached through loopback.
 */
export function tunnelUrl (forward: ForwardedPortConfig): string|null {
    if (forward.type !== PortForwardType.Local) {
        return null
    }
    const host = !forward.host || forward.host === '0.0.0.0' ? '127.0.0.1' : forward.host
    const scheme = forward.port === 443 || forward.targetPort === 443 ? 'https' : 'http'
    return `${scheme}://${host}:${forward.port}`
}

/** Headed by the label when it is the description, which the row may cut short */
export function tunnelTooltip (label: string, detail: string, body: string): string {
    return label === detail ? body : `${label}\n${body}`
}

function liveRow (forward: LiveForward, key: string, tab: SSHTabComponent|null, profileId: string|null, sessionName: string): ActiveTunnel {
    const detail = formatTunnel(forward)
    const label = forward.description?.trim() || detail
    return { tab, profileId, sessionName, label, detail, url: tunnelUrl(forward), state: 'live', tooltip: tunnelTooltip(label, detail, detail), key }
}

/** The tooltip derives from these fields, so it is left out */
export function sameTunnels (a: ActiveTunnel[], b: ActiveTunnel[]): boolean {
    return a.length === b.length && a.every((tunnel, i) =>
        tunnel.tab === b[i].tab &&
        tunnel.profileId === b[i].profileId &&
        tunnel.label === b[i].label &&
        tunnel.detail === b[i].detail &&
        tunnel.url === b[i].url &&
        tunnel.sessionName === b[i].sessionName &&
        tunnel.state === b[i].state)
}

export function sameSessions (a: ActiveSession[], b: ActiveSession[]): boolean {
    return a.length === b.length && a.every((session, i) =>
        session.tab === b[i].tab &&
        session.focused === b[i].focused &&
        session.name === b[i].name &&
        session.icon === b[i].icon &&
        session.color === b[i].color &&
        session.title === b[i].title)
}
