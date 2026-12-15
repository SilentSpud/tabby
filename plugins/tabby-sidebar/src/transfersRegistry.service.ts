import { filesize } from 'filesize'
import { EventEmitter, Injectable, ConfigService, FileDownload, FileTransfer, PlatformService, TranslateService } from 'tabby-core'
import { ReactiveController } from './reactive'
import { changeZone } from './zone'

export type TransferDirection = 'up'|'down'
/**
 * `unsound` is a transfer that *finished* but whose arrival check failed: every
 * byte we knew of was served, yet the file at destination is missing or has the
 * wrong size. Distinct from `failed` because "interrupted at N %" would be a lie —
 * nothing was interrupted, the copy just is not what it should be.
 */
export type TransferState = 'active'|'done'|'cancelled'|'failed'|'unsound'

/**
 * What a transfer is *about*, which the `FileTransfer` object cannot say:
 * `getName()` is all it exposes. Supplied by whoever starts the transfer —
 * the only party that knows — and shown on the line's tooltip.
 */
export interface TransferContext {
    remotePath?: string
    /** The owning SSH tab's display name, same fallback rule as the sessions list. */
    sessionLabel?: string
    /** The owning SSH tab's identity, from `sessionKeyOf()`. 0 or absent when unknown. */
    sessionKey?: number
}

const sessionKeys = new WeakMap<object, number>()
let nextSessionKey = 1

/**
 * A number standing for one tab for as long as it lives, 0 for none.
 *
 * The transfer list tells the rows of the session on screen from the others,
 * and the display label cannot do it, because two tabs of the same profile
 * carry the same name and a tab renamed after its transfer started no longer
 * matches its own rows. The tab object itself is the identity. It is kept in a
 * WeakMap rather than on the entry, so a line of history does not hold a
 * closed tab in memory. A reconnect keeps the tab, hence the key.
 */
export function sessionKeyOf (tab: object|null|undefined): number {
    if (!tab) {
        return 0
    }
    let key = sessionKeys.get(tab)
    if (!key) {
        key = nextSessionKey++
        sessionKeys.set(tab, key)
    }
    return key
}

/**
 * One line of the panel.
 *
 * Every displayed value is a plain field, refreshed on a tick — never a call
 * into the transfer from the template. A getter there would be re-evaluated on
 * every change detection pass, and Tabby runs a great many of them (piège #54).
 */
export interface TransferEntry {
    id: number
    transfer: FileTransfer
    direction: TransferDirection
    name: string
    size: number
    percent: number
    /** Bytes per second, smoothed here rather than read from the transfer — see `tick()`. */
    speed: number
    state: TransferState
    /** Formatted once: the size never changes, and formatting it per pass would be the very mistake above. */
    sizeLabel: string
    speedLabel: string
    /** Time since the drop, counting up. Frozen at the final duration once the transfer ends. */
    elapsedLabel: string
    /** Empty whenever it cannot be told honestly: unknown size, stalled, or already over. */
    etaLabel: string
    startedAtMs: number
    lastBytes: number
    lastTickAt: number
    /** What killed the transfer, shown on hover. Empty unless the state is `failed`. */
    failureReason: string
    /** Where the entry lives on the server. Empty when the starter never said. */
    remotePath: string
    /** Which session carries it. Empty when the starter never said. */
    sessionLabel: string
    /** That session's identity, see `sessionKeyOf()`. 0 when the starter never said. */
    sessionKey: number
    /**
     * True when the row belongs to a known session other than the one on
     * screen, which makes the row show its session label. A field rather than
     * a template call, refreshed by `setCurrentSession()` (piège #54).
     */
    otherSession: boolean
    /** The row's whole tooltip, composed once — name, remote path and session on their own lines. */
    tooltip: string
    /** Font Awesome class of the row's icon, see `iconFor()`. */
    icon: string
}

/**
 * The icon of a row. An arrow while the transfer runs or has failed, a mark of the outcome otherwise. Exactly one class, so two glyphs
 * never compete for the same icon.
 */
function iconFor (direction: TransferDirection, state: TransferState): string {
    switch (state) {
        case 'done': return 'nf-fa-check'
        case 'cancelled': return 'nf-fa-ban'
        case 'unsound': return 'nf-fa-circle_exclamation'
        default: return direction === 'down' ? 'nf-fa-arrow_down' : 'nf-fa-arrow_up'
    }
}

/** How often the visible figures are recomputed while something is running. */
const TICK_MS = 500

/**
 * Weight of the newest sample in the smoothed speed.
 *
 * Low on purpose. The point of smoothing is the ETA: a figure that swings
 * between 3 and 50 seconds is worse than none, and SFTP throughput is naturally
 * lumpy — a chunk served from cache lands in a millisecond, the next waits on
 * the network.
 */
const SPEED_SMOOTHING = 0.25

/**
 * The one formatting of a transfer's speed — a plain `bytes/s` reading, blank
 * while nothing has moved yet. Exported rather than kept private: the active
 * sessions list's compact aggregate (sidebarTree.component.ts) reuses it for
 * its own combined-speed segment instead of duplicating the `filesize()` call
 * with its own rounding.
 */
export function formatSpeed (bytesPerSecond: number): string {
    return bytesPerSecond > 0 ? `${filesize(bytesPerSecond, { round: 1 })}/s` : ''
}

/** `1:07`, `12:05`, `1:02:33` — minutes and seconds, hours only when there are any. */
function formatDuration (totalSeconds: number): string {
    const s = Math.max(0, Math.round(totalSeconds))
    const hours = Math.floor(s / 3600)
    const minutes = Math.floor(s % 3600 / 60)
    const seconds = s % 60
    const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0')
    return `${hours > 0 ? `${hours}:` : ''}${mm}:${String(seconds).padStart(2, '0')}`
}

/**
 * Every file transfer of the application, as the sidebar shows them.
 *
 * Fed by `fileTransferStarted$` — the same stream Tabby's own tab bar
 * subscribes to — rather than by a registry of our own. That is what the
 * roadmap's option (c) proposed, and it means this panel reflects *all*
 * transfers, including those started by the native SFTP panel or another
 * plugin, not just the ones this plugin initiates.
 *
 * Completed entries are kept as history until dismissed, in memory only:
 * `config.yaml` has no business growing a transfer log, and neither has
 * localStorage.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusTransfersService extends ReactiveController {
    entries: TransferEntry[] = []
    /** What the header badge shows — a field, not a getter, for the reason given above. */
    summary = ''
    /** The full breakdown, on hover: the badge itself only has room for what matters now. */
    summaryTitle = ''
    /** `sessionKeyOf()` the focused pane, kept current by the sidebar. */
    private currentSessionKey = 0
    private counter = 0
    private timer: ReturnType<typeof setInterval>|null = null

    /**
     * Fires whenever an entry is added or leaves the `active` state, and when
     * one is dropped or the list is cleared — never on the tick's per-entry
     * percent/speed refresh, which nothing outside this service needs to react
     * to. Consumed by the sidebar tree's per-profile activity arrows, so they
     * can recompute their own precomputed map without polling the registry
     * from a template getter (piège #54).
     *
     * Emitted from inside code that already runs in the Angular zone — `track()`
     * wraps its body in `zone.run()`, `finish()` only ever runs from `tick()`
     * (itself scheduled from inside that same `zone.run()`) or from
     * `markFailed()`/`markUnsound()` (their own `zone.run()`), and `remove()`/
     * `clear()` are only ever called from a template click binding. A subscriber
     * outside this service should still not assume that and re-enter the zone
     * itself if it mutates state a template reads (piège #41).
     */
    readonly changed = new EventEmitter<void>()

    private zone = changeZone(() => this.$changed())

    constructor (
        platform: PlatformService,
        private config: ConfigService,
        private translate: TranslateService,
    ) {
        super()
        platform.fileTransferStarted$.subscribe(transfer => this.track(transfer))
    }

    /**
     * Whether the transfers panel is on. Off means this service does nothing at
     * all — no history, no tick. Read from the config rather than from the tree
     * component, which is not always mounted.
     */
    get enabled (): boolean {
        return this.config.store.sidebarPlus?.showTransfers ?? true
    }

    get activeCount (): number {
        return this.entries.filter(entry => entry.state === 'active').length
    }

    /**
     * Records a transfer. Public for one this plugin starts itself: sent through
     * `PlatformService`, it would also open Tabby's own transfers dropdown.
     */
    track (transfer: FileTransfer, context?: TransferContext): void {
        // The single gate for both feeds — `fileTransferStarted$` above and our
        // own callers here. Placed on the way in rather than at the panel: an
        // entry recorded for a switched-off panel would grow a list nobody can
        // reach and keep the 500 ms tick running for it. The transfer itself is
        // untouched; only its bookkeeping is declined.
        if (!this.enabled) {
            return
        }
        this.zone.run(() => {
            const size = transfer.getSize()
            const now = Date.now()
            const direction: TransferDirection = transfer instanceof FileDownload ? 'down' : 'up'
            const entry: TransferEntry = {
                id: this.counter++,
                transfer,
                direction,
                name: transfer.getName(),
                size,
                percent: 0,
                speed: 0,
                state: 'active',
                sizeLabel: size > 0 ? String(filesize(size)) : '',
                speedLabel: '',
                elapsedLabel: formatDuration(0),
                etaLabel: '',
                startedAtMs: now,
                // A resumed download starts with the bytes the interrupted one wrote
                lastBytes: transfer.getCompletedBytes(),
                lastTickAt: now,
                failureReason: '',
                remotePath: context?.remotePath ?? '',
                sessionLabel: context?.sessionLabel ?? '',
                sessionKey: context?.sessionKey ?? 0,
                otherSession: false,
                tooltip: '',
                icon: iconFor(direction, 'active'),
            }
            entry.otherSession = this.isOtherSession(entry)
            entry.tooltip = this.composeTooltip(entry)
            this.entries.unshift(entry)
            this.refreshSummary()
            this.startTicking()
            this.changed.emit()
        })
    }

    /**
     * Completes an entry's context after the fact.
     *
     * Needed by the one feed that cannot pass it at `track()` time: a transfer
     * started through `platform.startDownload()`/`startUpload()` is registered
     * by the `fileTransferStarted$` subscription, synchronously, *inside* that
     * call — the caller only holds the transfer once it is already tracked.
     * Attaching afterwards closes the gap without a second bookkeeping path.
     */
    attachContext (transfer: FileTransfer, context: TransferContext): void {
        const entry = this.entries.find(candidate => candidate.transfer === transfer)
        if (!entry) {
            return
        }
        entry.remotePath = context.remotePath ?? entry.remotePath
        entry.sessionLabel = context.sessionLabel ?? entry.sessionLabel
        entry.sessionKey = context.sessionKey ?? entry.sessionKey
        entry.otherSession = this.isOtherSession(entry)
        entry.tooltip = this.composeTooltip(entry)
    }

    /**
     * Tells the list which session is on screen, by its `sessionKeyOf()`.
     *
     * Called by the sidebar on every focus change and on its 2s pass. The
     * flags are only recomputed when the focus really moved.
     */
    setCurrentSession (key: number): void {
        if (key === this.currentSessionKey) {
            return
        }
        this.currentSessionKey = key
        for (const entry of this.entries) {
            entry.otherSession = this.isOtherSession(entry)
        }
    }

    /**
     * Whether a row names a session, and a session other than the focused one.
     *
     * Compared by identity, never by label. A row whose starter gave no
     * identity (a transfer of Tabby's own SFTP panel, say) is left unmarked,
     * since nothing honest can be said about it.
     */
    private isOtherSession (entry: TransferEntry): boolean {
        return !!entry.sessionLabel && entry.sessionKey !== 0 && entry.sessionKey !== this.currentSessionKey
    }

    /** One line each, present parts only: the tooltip is read on hover, not parsed. */
    private composeTooltip (entry: TransferEntry): string {
        const parts = [entry.name]
        if (entry.remotePath) {
            parts.push(entry.remotePath)
        }
        if (entry.sessionLabel) {
            parts.push(this.translate.instant('Session: {label}', { label: entry.sessionLabel }))
        }
        return parts.join('\n')
    }

    /**
     * Marks a transfer that died instead of finishing.
     *
     * Nothing else can. The tick only ever reads `isCancelled()` and
     * `isComplete()`, and a transfer whose SSH transport disappeared answers
     * false to both: its line stayed `active` for good, frozen at whatever
     * percentage it had reached, speed decaying to zero — which reads as "still
     * going" for something that is over. Only the caller awaiting the transfer
     * sees the rejection, so the caller is who reports it here.
     */
    markFailed (transfer: FileTransfer, reason?: string): void {
        this.zone.run(() => {
            const entry = this.entries.find(candidate => candidate.transfer === transfer)
            if (!entry || entry.state !== 'active') {
                return
            }
            this.finish(entry, 'failed', Date.now())
            entry.failureReason = reason ?? ''
            this.refreshSummary()
            if (!this.activeCount) {
                this.stopTicking()
            }
        })
    }

    /**
     * Marks a transfer that finished but did not arrive sound.
     *
     * Reported by the arrival check that runs after a download to an imposed
     * path — the only route where a destination exists to inspect. By the time
     * the check runs, the tick may already have flipped the line to `done`,
     * which is why `done` is accepted here where `markFailed()` refuses it:
     * this is precisely a verdict *on* a finished transfer.
     */
    markUnsound (transfer: FileTransfer, reason?: string): void {
        this.zone.run(() => {
            const entry = this.entries.find(candidate => candidate.transfer === transfer)
            if (!entry || (entry.state !== 'active' && entry.state !== 'done')) {
                return
            }
            this.finish(entry, 'unsound', Date.now())
            entry.failureReason = reason ?? ''
            this.refreshSummary()
            if (!this.activeCount) {
                this.stopTicking()
            }
        })
    }

    /**
     * Says what is happening rather than just how many lines there are.
     *
     * A bare count next to the title read as "Transferts2" and told nothing:
     * two running? two finished? The badge now spells out the state that is
     * worth acting on — something still in flight — and falls back to the plain
     * total when everything is over, the breakdown moving to the tooltip.
     */
    private refreshSummary (): void {
        const active = this.activeCount
        const done = this.entries.filter(entry => entry.state === 'done').length
        const cancelled = this.entries.filter(entry => entry.state === 'cancelled').length
        // Counted together for the badge: to someone deciding whether to look,
        // "the copy is not sound" and "the copy died" are the same news.
        const failed = this.entries.filter(entry => entry.state === 'failed' || entry.state === 'unsound').length
        const unsound = this.entries.filter(entry => entry.state === 'unsound').length
        // A failure outranks the plain total even when nothing is running: it is
        // the one state the user has to know about without opening the list.
        this.summary = active > 0
            ? this.translate.instant('{count} running', { count: active })
            : failed > 0
                ? this.translate.instant('{count, plural, one {# interrupted} other {# interrupted}}', { count: failed })
                : String(this.entries.length)
        const parts: string[] = []
        if (active > 0) {
            parts.push(this.translate.instant('{count} running', { count: active }))
        }
        if (done > 0) {
            parts.push(this.translate.instant('{count, plural, one {# finished} other {# finished}}', { count: done }))
        }
        if (cancelled > 0) {
            parts.push(this.translate.instant('{count, plural, one {# cancelled} other {# cancelled}}', { count: cancelled }))
        }
        if (failed - unsound > 0) {
            parts.push(this.translate.instant('{count, plural, one {# interrupted} other {# interrupted}}', { count: failed - unsound }))
        }
        if (unsound > 0) {
            parts.push(this.translate.instant('{count, plural, one {# incomplete at destination} other {# incomplete at destination}}', { count: unsound }))
        }
        this.summaryTitle = parts.join(', ')
    }

    /**
     * Runs only while something is in flight.
     *
     * A permanent interval would trigger a change detection pass twice a second
     * for a panel that is idle almost always — the exact cost this panel was
     * asked to avoid paying elsewhere.
     */
    private startTicking (): void {
        if (this.timer) {
            return
        }
        this.timer = setInterval(() => this.tick(), TICK_MS)
    }

    private tick (): void {
        let stillRunning = false
        const now = Date.now()
        for (const entry of this.entries) {
            if (entry.state !== 'active') {
                continue
            }
            if (entry.transfer.isCancelled()) {
                this.finish(entry, 'cancelled', now)
                continue
            }
            const completed = entry.transfer.getCompletedBytes()
            entry.percent = entry.size > 0 ? Math.min(100, Math.round(completed / entry.size * 100)) : 0
            entry.elapsedLabel = formatDuration((now - entry.startedAtMs) / 1000)
            this.updateSpeed(entry, completed, now)
            // `isComplete()` alone is not enough for a zero-byte transfer,
            // whose completed/size ratio never moves off 0.
            if (entry.transfer.isComplete() || (entry.size > 0 && completed >= entry.size)) {
                entry.percent = 100
                this.finish(entry, 'done', now)
                continue
            }
            stillRunning = true
        }
        this.refreshSummary()
        if (!stillRunning) {
            this.stopTicking()
        }
    }

    /**
     * Recomputes the smoothed speed, and from it the ETA.
     *
     * The transfer's own `getSpeed()` is not used: it reports the last chunk's
     * rate, measured between two `increaseProgress()` calls, so it swings by an
     * order of magnitude from one chunk to the next. Averaging over the bytes
     * that actually moved between two ticks is both steadier and independent of
     * how the transport happens to chop the stream up.
     */
    private updateSpeed (entry: TransferEntry, completed: number, now: number): void {
        const seconds = (now - entry.lastTickAt) / 1000
        if (seconds > 0) {
            const instant = Math.max(0, completed - entry.lastBytes) / seconds
            entry.speed = entry.speed > 0
                ? entry.speed * (1 - SPEED_SMOOTHING) + instant * SPEED_SMOOTHING
                : instant
        }
        entry.lastBytes = completed
        entry.lastTickAt = now
        entry.speedLabel = formatSpeed(entry.speed)

        // Left blank rather than guessed: with no size there is nothing to
        // subtract from, and a stalled transfer would otherwise show an ETA
        // growing towards infinity.
        const remaining = entry.size - completed
        entry.etaLabel = entry.size > 0 && remaining > 0 && entry.speed > 0
            ? formatDuration(remaining / entry.speed)
            : ''
    }

    /** Freezes a finished line: the duration it took, and no figure that keeps moving. */
    private finish (entry: TransferEntry, state: TransferState, now: number): void {
        entry.state = state
        entry.icon = iconFor(entry.direction, state)
        entry.elapsedLabel = formatDuration((now - entry.startedAtMs) / 1000)
        entry.etaLabel = ''
        entry.speedLabel = ''
        // Every route here leaves `active`, which the per-profile arrows count.
        this.changed.emit()
    }

    private stopTicking (): void {
        if (this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
    }

    /**
     * Drops one line — cancelling it first when it is still running.
     *
     * Same semantics as Tabby's own transfers menu: removing a live transfer
     * *stops* it rather than just hiding it, which is the only reading that
     * does not leave an invisible transfer writing to a server.
     */
    remove (entry: TransferEntry): void {
        if (entry.state === 'active') {
            entry.transfer.cancel()
        }
        this.entries = this.entries.filter(candidate => candidate !== entry)
        this.refreshSummary()
        if (!this.activeCount) {
            this.stopTicking()
        }
        this.changed.emit()
    }

    /** Clears the list. Live transfers are cancelled — the caller asks first. */
    clear (): void {
        for (const entry of this.entries) {
            if (entry.state === 'active') {
                entry.transfer.cancel()
            }
        }
        this.entries = []
        this.refreshSummary()
        this.stopTicking()
        this.changed.emit()
    }
}
