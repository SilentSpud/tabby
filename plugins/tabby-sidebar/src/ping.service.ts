import { Injectable, ConfigService } from 'tabby-core'
import { ReactiveController } from './reactive'
import { changeZone } from './zone'
import { SSHTabComponent } from './host'

/** What the dot next to a session shows. */
export type PingState = 'good'|'fair'|'poor'|'unknown'

/** Above these, in milliseconds, the dot changes colour. Deliberately not configurable yet — nobody has asked for a threshold, and two numbers in the settings page would need explaining. */
const FAIR_ABOVE_MS = 80
const POOR_ABOVE_MS = 250
/** Longest a probe waits for its answer. */
const PING_TIMEOUT_MS = 10_000

/** The last round trip measured on a session, and when. */
interface PingSample {
    ms: number
    at: number
}

/**
 * Round-trip latency of the live SSH sessions, measured on the sessions
 * themselves with `SSHSession.ping()` (`ssh_ping`): a `keepalive@openssh.com`
 * request answered by the server, rather than an ICMP ping or a TCP connect.
 *
 *   - it measures the *encrypted round trip of this session* — the delay that
 *     is felt when typing — where ICMP measures the host and is commonly
 *     filtered outright, which would show red on a perfectly good link;
 *   - it opens nothing: no channel, no remote command, no new connection (a
 *     TCP probe would leave a trail in the server's auth log every tick), so it
 *     works on servers without SFTP too.
 *
 * It waits behind the connection's own traffic, so a probe sent during a large
 * transfer reads high — that is the session genuinely being slow to answer.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusPingService extends ReactiveController {
    private samples = new Map<SSHTabComponent, PingSample>()
    /** Probes in flight, so a slow answer cannot pile up behind itself. */
    private inFlight = new Set<SSHTabComponent>()

    private zone = changeZone(() => this.$changed())

    constructor (
        private config: ConfigService,
    ) {
        super()
    }

    /** 0 disables the whole thing, which is the default — see the settings tab. */
    get intervalMs (): number {
        return Math.max(0, Number(this.config.store.sidebarPlus?.pingIntervalSeconds ?? 0)) * 1000
    }

    /**
     * Called on the tree's existing 2s poll, once per live session: no timer of
     * its own, on purpose. The tunnels list is refreshed the same way, and a
     * second interval in the sidebar is a second thing to remember to stop.
     */
    poll (tabs: SSHTabComponent[]): void {
        const interval = this.intervalMs
        if (!interval) {
            // Measurements go stale the moment the feature is switched off:
            // showing the last known latency of a session nobody is measuring
            // any more would be a number with no date on it.
            if (this.samples.size) {
                this.samples.clear()
            }
            return
        }
        const live = new Set(tabs)
        for (const tab of this.samples.keys()) {
            if (!live.has(tab)) {
                this.samples.delete(tab)
            }
        }
        const now = Date.now()
        for (const tab of tabs) {
            const sample = this.samples.get(tab)
            if (!sample || now - sample.at >= interval) {
                void this.probe(tab)
            }
        }
    }

    state (tab: SSHTabComponent): PingState {
        const sample = this.samples.get(tab)
        if (!sample) {
            return 'unknown'
        }
        if (sample.ms > POOR_ABOVE_MS) {
            return 'poor'
        }
        return sample.ms > FAIR_ABOVE_MS ? 'fair' : 'good'
    }

    /**
     * The last measured round trip, or null when there is none — probing off,
     * first probe not back yet, or a server that stopped answering.
     *
     * The raw number rather than a sentence: the tooltip that shows it is a
     * compact `profil | 13 ms | 1m 47s`, so the wording belongs to the caller
     * and a placeholder here would have to be dropped by it anyway.
     */
    latencyMs (tab: SSHTabComponent): number|null {
        return this.samples.get(tab)?.ms ?? null
    }

    /**
     * One timed round trip. A failure (timeout, or the session dropping
     * mid-probe) clears the sample, so a server that stopped answering does not
     * keep its last green dot; the next tick tries again.
     */
    private async probe (tab: SSHTabComponent): Promise<void> {
        const session = tab.sshSession
        if (!session || this.inFlight.has(tab)) {
            return
        }
        this.inFlight.add(tab)
        try {
            let ms: number|null
            try {
                // No longer than a tick, so a hung server shows before the next one
                ms = Math.round(await session.ping(Math.min(this.intervalMs, PING_TIMEOUT_MS)))
            } catch {
                ms = null
            }
            // russh resolves outside Angular's zone — the browser build of
            // zone.js does not patch Node's promises, so the dot would keep its
            // old colour until something else triggered a cycle (piège #41).
            this.zone.run(() => {
                if (ms === null) {
                    this.samples.delete(tab)
                } else {
                    this.samples.set(tab, { ms, at: Date.now() })
                }
            })
        } finally {
            this.inFlight.delete(tab)
        }
    }
}
