import { BehaviorSubject, filter, firstValueFrom } from 'rxjs'
import type { Terminal } from '@xterm/xterm'

/** Output xterm may hold unparsed before writes wait (UTF-16 code units) */
const PARSER_HIGH_WATERMARK = 1024 * 1024
/** ...and how far it has to catch up before they go on */
const PARSER_LOW_WATERMARK = 256 * 1024

/** Holds back writes while xterm's parser is too far behind */
export class FlowControl {
    private blocked = false
    private blocked$ = new BehaviorSubject<boolean>(false)
    /** Written to xterm, not yet parsed */
    private unparsed = 0
    /** Writes waiting for the parser to catch up */
    private waiting = 0

    constructor (
        private xterm: () => Terminal,
        private highWatermark = PARSER_HIGH_WATERMARK,
        private lowWatermark = PARSER_LOW_WATERMARK,
    ) { }

    /** Resolves once `data` is handed to xterm, which can be after the parser caught up */
    async write (data: string): Promise<void> {
        while (this.blocked) {
            this.waiting++
            await firstValueFrom(this.blocked$.pipe(filter(x => !x)))
            this.waiting--
        }
        const length = data.length
        this.unparsed += length
        if (this.unparsed > this.highWatermark) {
            this.setBlocked(true)
        }
        this.xterm().write(data, () => {
            this.unparsed -= length
            if (this.unparsed <= this.lowWatermark) {
                this.setBlocked(false)
            }
        })
    }

    /** Resolves once everything written so far has been parsed */
    async drain (): Promise<void> {
        while (this.blocked || this.waiting) {
            await (this.blocked ? firstValueFrom(this.blocked$.pipe(filter(x => !x))) : Promise.resolve())
        }
        await new Promise<void>(resolve => this.xterm().write('', resolve))
    }

    private setBlocked (blocked: boolean): void {
        if (this.blocked !== blocked) {
            this.blocked = blocked
            this.blocked$.next(blocked)
        }
    }
}

/** Session output the terminal can buffer before the backend stops getting credit for more */
const BACKLOG_HIGH_WATERMARK = 1024 * 1024
const BACKLOG_LOW_WATERMARK = 256 * 1024

/**
 * Counts output handed to the terminal whose write hasn't resolved. Past the high watermark
 * `hold(true)` makes the session keep its credit, so the backend pauses the producer until
 * xterm catches up. A write to an unloaded terminal resolves at once, so hidden tabs never hold
 */
export class OutputBacklog {
    private size = 0
    private holding = false
    private disposed = false

    constructor (
        private hold: (on: boolean) => void,
        private highWatermark = BACKLOG_HIGH_WATERMARK,
        private lowWatermark = BACKLOG_LOW_WATERMARK,
    ) { }

    get pending (): number { return this.size }

    track (length: number, write: Promise<unknown>): void {
        this.size += length
        this.update()
        const done = () => {
            this.size -= length
            this.update()
        }
        write.then(done, done)
    }

    /** The session is going away: let go of its credit and stop tracking */
    dispose (): void {
        this.disposed = true
        this.setHolding(false)
    }

    private update (): void {
        if (this.size > this.highWatermark) {
            this.setHolding(true)
        } else if (this.size <= this.lowWatermark) {
            this.setHolding(false)
        }
    }

    private setHolding (on: boolean): void {
        if (this.holding === on || on && this.disposed) {
            return
        }
        this.holding = on
        this.hold(on)
    }
}
