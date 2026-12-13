import { Subject, Observable } from 'rxjs'
import { stringToBytes } from 'tabby-core'
import { SessionMiddleware } from '../api/middleware'
import { TMUX_DCS_END, TMUX_DCS_START, TmuxControlEvent, TmuxControlParser } from './protocol'

const ESC = 0x1b
/** A DCS prefix held back at a chunk's end is let through after this long */
const PREFIX_FLUSH_DELAY = 50

function indexOfSequence (data: Uint8Array, seq: Uint8Array): number {
    let pos = data.indexOf(seq[0])
    while (pos !== -1 && pos + seq.length <= data.length) {
        let match = true
        for (let i = 1; i < seq.length; i++) {
            if (data[pos + i] !== seq[i]) {
                match = false
                break
            }
        }
        if (match) {
            return pos
        }
        pos = data.indexOf(seq[0], pos + 1)
    }
    return -1
}

/** Length of the longest suffix of `data` that is a proper prefix of `seq` */
function partialSuffix (data: Uint8Array, seq: Uint8Array): number {
    for (let n = Math.min(seq.length - 1, data.length); n > 0; n--) {
        let match = true
        for (let i = 0; i < n; i++) {
            if (data[data.length - n + i] !== seq[i]) {
                match = false
                break
            }
        }
        if (match) {
            return n
        }
    }
    return 0
}

export type TmuxHostKeyAction = 'detach' | 'force-quit'

/**
 * Finds `tmux -CC`'s DCS in a session's output and, while control mode lasts, passes control
 * lines to the parser instead of the terminal. See docs/tmux-control-mode.md.
 */
export class TmuxControlMiddleware extends SessionMiddleware {
    get started$ (): Observable<void> { return this.started }
    get events$ (): Observable<TmuxControlEvent> { return this.events }
    /** Control mode ended: `%exit`, force quit or the session closed */
    get ended$ (): Observable<void> { return this.ended }
    get hostKey$ (): Observable<TmuxHostKeyAction> { return this.hostKey }

    get active (): boolean { return this.parser !== null }

    private started = new Subject<void>()
    private events = new Subject<TmuxControlEvent>()
    private ended = new Subject<void>()
    private hostKey = new Subject<TmuxHostKeyAction>()
    private parser: TmuxControlParser|null = null
    private held = new Uint8Array()
    private heldTimer?: ReturnType<typeof setTimeout>
    private stripST = false

    constructor (private enabled: () => boolean) {
        super()
    }

    feedFromSession (data: Uint8Array): void {
        if (this.parser) {
            this.feedControl(data)
            return
        }
        if (this.stripST) {
            this.stripST = false
            if (data[0] === TMUX_DCS_END[0] && data[1] === TMUX_DCS_END[1]) {
                data = data.subarray(2)
            }
        }
        if (this.held.length) {
            clearTimeout(this.heldTimer)
            data = concat(this.held, data)
            this.held = new Uint8Array()
        }
        if (!this.enabled() || data.indexOf(ESC) === -1) {
            this.outputToTerminal.next(data)
            return
        }
        const start = indexOfSequence(data, TMUX_DCS_START)
        if (start === -1) {
            const partial = partialSuffix(data, TMUX_DCS_START)
            if (partial) {
                this.held = data.slice(data.length - partial)
                this.heldTimer = setTimeout(() => this.flushHeld(), PREFIX_FLUSH_DELAY)
                data = data.subarray(0, data.length - partial)
            }
            if (data.length) {
                this.outputToTerminal.next(data)
            }
            return
        }
        if (start > 0) {
            this.outputToTerminal.next(data.subarray(0, start))
        }
        this.parser = new TmuxControlParser()
        this.started.next()
        this.feedControl(data.subarray(start + TMUX_DCS_START.length))
    }

    feedFromTerminal (data: Uint8Array): void {
        if (!this.parser) {
            super.feedFromTerminal(data)
            return
        }
        // Typing here must not reach tmux as commands
        if (data.length === 1 && (data[0] === 0x71 || data[0] === ESC || data[0] === 0x03)) {
            this.hostKey.next('detach')
        } else if (data.length === 1 && data[0] === 0x58) {
            this.hostKey.next('force-quit')
        }
    }

    /** Sends one control-mode command line */
    sendCommand (command: string): void {
        if (this.parser) {
            this.outputToSession.next(stringToBytes(command + '\n'))
        }
    }

    /** Leaves control mode locally, e.g. when tmux stopped answering */
    stop (message?: string): void {
        if (!this.parser) {
            return
        }
        this.parser = null
        this.ended.next()
        if (message) {
            this.outputToTerminal.next(stringToBytes(message))
        }
    }

    /** Text for the host terminal while control mode lasts */
    writeToHost (text: string): void {
        this.outputToTerminal.next(stringToBytes(text))
    }

    close (): void {
        clearTimeout(this.heldTimer)
        this.stop()
        this.started.complete()
        this.events.complete()
        this.ended.complete()
        this.hostKey.complete()
        super.close()
    }

    private feedControl (data: Uint8Array) {
        const parser = this.parser!
        for (const event of parser.feed(data)) {
            this.events.next(event)
            if (this.parser !== parser) {
                return
            }
        }
        if (!parser.exited) {
            return
        }
        this.parser = null
        this.ended.next()
        let rest = parser.takePending()
        if (rest[0] === TMUX_DCS_END[0] && rest[1] === TMUX_DCS_END[1]) {
            rest = rest.subarray(2)
        } else if (!rest.length) {
            this.stripST = true
        }
        if (rest.length) {
            this.feedFromSession(rest)
        }
    }

    private flushHeld () {
        const held = this.held
        this.held = new Uint8Array()
        if (held.length) {
            this.outputToTerminal.next(held)
        }
    }
}

function concat (a: Uint8Array, b: Uint8Array): Uint8Array {
    const out = new Uint8Array(a.length + b.length)
    out.set(a)
    out.set(b, a.length)
    return out
}
