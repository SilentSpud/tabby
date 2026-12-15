import { filesize } from 'filesize'
import { Injectable, ConfigService, FileDownload, FileTransfer, PlatformService, TranslateService } from 'tabby-core'
import { field } from './components/tree/state'

export type TransferDirection = 'up'|'down'
export type TransferState = 'active'|'done'|'cancelled'

/**
 * One line of the panel, replaced rather than changed: a tick that moves a
 * figure publishes a new object, which re-renders that line alone. Every
 * shown value is computed on the tick, never read off the transfer by the view.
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
    /** Font Awesome class of the row's icon, see `iconFor()`. */
    icon: string
}

/** An arrow while the transfer runs, a mark of the outcome otherwise. */
function iconFor (direction: TransferDirection, state: TransferState): string {
    switch (state) {
        case 'done': return 'nf-fa-check'
        case 'cancelled': return 'nf-fa-ban'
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

/** A `bytes/s` reading, blank while nothing has moved yet. */
function formatSpeed (bytesPerSecond: number): string {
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
export class SidebarPlusTransfersService {
    private readonly list = field<readonly TransferEntry[]>([])
    private readonly badge = field({ summary: '', title: '' }, (a, b) => a.summary === b.summary && a.title === b.title)
    private counter = 0
    private timer: ReturnType<typeof setInterval>|null = null

    constructor (
        platform: PlatformService,
        private config: ConfigService,
        private translate: TranslateService,
    ) {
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

    get entries (): readonly TransferEntry[] {
        return this.list()
    }

    /** What the header badge shows */
    get summary (): string {
        return this.badge().summary
    }

    /** The full breakdown, on hover: the badge itself only has room for what matters now. */
    get summaryTitle (): string {
        return this.badge().title
    }

    get activeCount (): number {
        return this.list().filter(entry => entry.state === 'active').length
    }

    /**
     * Records a transfer. Public for one this plugin starts itself: sent through
     * `PlatformService`, it would also open Tabby's own transfers dropdown.
     */
    track (transfer: FileTransfer): void {
        // The single gate for both feeds — `fileTransferStarted$` above and our
        // own callers here. Placed on the way in rather than at the panel: an
        // entry recorded for a switched-off panel would grow a list nobody can
        // reach and keep the 500 ms tick running for it. The transfer itself is
        // untouched; only its bookkeeping is declined.
        if (!this.enabled) {
            return
        }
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
            icon: iconFor(direction, 'active'),
        }
        this.publish([entry, ...this.list.peek()])
        this.startTicking()
    }

    /**
     * Says what is happening rather than just how many lines there are.
     *
     * A bare count next to the title read as "Transferts2" and told nothing:
     * two running? two finished? The badge now spells out the state that is
     * worth acting on — something still in flight — and falls back to the plain
     * total when everything is over, the breakdown moving to the tooltip.
     */
    private publish (entries: readonly TransferEntry[]): void {
        this.list.set(entries)
        const active = entries.filter(entry => entry.state === 'active').length
        const done = entries.filter(entry => entry.state === 'done').length
        const cancelled = entries.filter(entry => entry.state === 'cancelled').length
        const summary = active > 0
            ? this.translate.instant('{count} running', { count: active })
            : String(entries.length)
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
        this.badge.set({ summary, title: parts.join(', ') })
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
        this.publish(this.list.peek().map(current => {
            if (current.state !== 'active') {
                return current
            }
            const entry = { ...current }
            if (entry.transfer.isCancelled()) {
                this.finish(entry, 'cancelled', now)
                return entry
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
                return entry
            }
            stillRunning = true
            return entry
        }))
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
        this.publish(this.list.peek().filter(candidate => candidate.id !== entry.id))
        if (!this.list.peek().some(candidate => candidate.state === 'active')) {
            this.stopTicking()
        }
    }

    /** Clears the list. Live transfers are cancelled — the caller asks first. */
    clear (): void {
        for (const entry of this.list.peek()) {
            if (entry.state === 'active') {
                entry.transfer.cancel()
            }
        }
        this.publish([])
        this.stopTicking()
    }
}
