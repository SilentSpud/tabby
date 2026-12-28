import { Terminal } from '@xterm/xterm'
import type { TabStatus } from 'tabby-core'
import { XtermSnapshot, restoreSnapshot } from './xtermSnapshot'
import { OutputScanner } from './outputScanner'

/** Output an unloaded terminal buffers before it loads again to parse it (UTF-16 code units) */
const MAX_PENDING_OUTPUT = 2 * 1024 * 1024
/** The most of that output a recovery token keeps */
const MAX_RECOVERED_PENDING_OUTPUT = 64 * 1024
/** How soon a terminal that loaded to take in more output than that is unloaded again */
const RE_UNLOAD_DELAY = 30 * 1000

export type PendingOutput = string | { cols: number, rows: number } | ((xterm: Terminal) => void)

/** What FitAddon needs to size the terminal, kept so an unloaded one can follow its pane */
export interface UnloadGeometry {
    cellWidth: number
    cellHeight: number
    paddingH: number
    paddingV: number
    scrollbar: number
}

/** @hidden */
export interface UnloadStats {
    unloads: number
    loads: number
    lastUnloadMs: number
    lastLoadMs: number
    snapshotSize: number
}

/** A terminal whose xterm is disposed while its tab is hidden: see XTermFrontend.unload() */
export class UnloadedTerminal {
    /** draining: waiting for xterm to parse what it has; unloaded: xterm disposed; loading: being re-created */
    phase: 'draining'|'unloaded'|'loading' = 'draining'
    /** Output, resizes and calls since unload() began, in order */
    pending: PendingOutput[] = []
    pendingSize = 0
    snapshot?: XtermSnapshot
    scanner?: OutputScanner
    geometry?: UnloadGeometry
    viewportY = 0
    /** saveState()'s result at unload */
    recoveryState = ''
    focus = false
    loading?: Promise<void>

    constructor (
        public cols: number,
        public rows: number,
        public pinned: boolean,
    ) { }

    /** Queues an item; output adds to {@link pendingSize} */
    push (item: PendingOutput): void {
        this.pending.push(item)
        if (typeof item === 'string') {
            this.pendingSize += item.length
        }
    }

    /** More output than is worth holding on to unparsed */
    get overflowing (): boolean {
        return this.pendingSize > MAX_PENDING_OUTPUT
    }

    /** The modes the output scanner tracks while the live xterm doesn't have all output yet */
    get scannedModes (): OutputScanner['modes']|undefined {
        return this.phase === 'unloaded' || this.phase === 'loading' ? this.scanner?.modes : undefined
    }

    /** Only history: resizes are left out, and so is the start of a lot of output */
    recoveryOutput (): string {
        const output = this.pending.filter(x => typeof x === 'string').join('')
        return this.recoveryState + output.slice(-MAX_RECOVERED_PENDING_OUTPUT)
    }

    /** FitAddon.proposeDimensions() from the kept geometry */
    proposeSize (element: HTMLElement): { cols: number, rows: number }|undefined {
        const geometry = this.geometry
        if (!geometry) {
            return undefined
        }
        const style = getComputedStyle(element)
        const height = parseInt(style.getPropertyValue('height'))
        const width = Math.max(0, parseInt(style.getPropertyValue('width')))
        if (!height || !width) {
            return undefined
        }
        return {
            cols: Math.max(2, Math.floor((width - geometry.paddingH - geometry.scrollbar) / geometry.cellWidth)),
            rows: Math.max(1, Math.floor((height - geometry.paddingV) / geometry.cellHeight)),
        }
    }

    /** Writes the snapshot and the queued items to a new xterm, waiting for each to be parsed */
    async replay (xterm: Terminal): Promise<void> {
        const written = () => new Promise<void>(resolve => xterm.write('', resolve))
        await restoreSnapshot(xterm, this.snapshot!)
        while (this.pending.length) {
            const item = this.pending.shift()!
            if (typeof item === 'string') {
                xterm.write(item)
                continue
            }
            await written()
            if (typeof item === 'function') {
                item(xterm)
            } else {
                xterm.resize(item.cols, item.rows)
            }
        }
        await written()
    }

    /** Hands xterm what was queued during {@link replay}, synchronously */
    flush (xterm: Terminal): void {
        while (this.pending.length) {
            const item = this.pending.shift()!
            if (typeof item === 'string') {
                xterm.write(item)
            } else if (typeof item === 'function') {
                item(xterm)
            } else {
                xterm.resize(item.cols, item.rows)
            }
        }
    }
}

/** A disposed xterm keeps its buffer: this tiny one stands in for it */
export function standInTerminal (cols: number, rows: number): Terminal {
    return new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true })
}

export function measureGeometry (xterm: Terminal, core: any): UnloadGeometry|undefined {
    const cell = core._renderService?.dimensions?.css?.cell
    const element = xterm.element
    if (!cell?.width || !cell.height || !element) {
        return undefined
    }
    const style = getComputedStyle(element)
    const px = (name: string) => parseInt(style.getPropertyValue(name)) || 0
    return {
        cellWidth: cell.width,
        cellHeight: cell.height,
        paddingH: px('padding-left') + px('padding-right'),
        paddingV: px('padding-top') + px('padding-bottom'),
        scrollbar: xterm.options.scrollback === 0 ? 0 : xterm.options.overviewRuler?.width || 14,
    }
}

/** Unloads a terminal again some time after it loaded while hidden */
export class ReUnloadTimer {
    /** unload() was refused for a live program status: retried once the status clears */
    heldByStatus = false
    private timeout?: ReturnType<typeof setTimeout>

    constructor (private unload: () => void) { }

    schedule (): void {
        this.cancel()
        this.timeout = setTimeout(() => this.unload(), RE_UNLOAD_DELAY)
    }

    cancel (): void {
        this.heldByStatus = false
        if (this.timeout !== undefined) {
            clearTimeout(this.timeout)
            this.timeout = undefined
        }
    }

    programStatusChanged (status: TabStatus|null): void {
        if (!status && this.heldByStatus) {
            this.schedule()
        }
    }
}

/** What {@link XtermUnloader} needs from XTermFrontend */
export interface UnloadHost {
    xterm (): Terminal
    pinned (): boolean
    disposed (): boolean
    /** Attached, attach() done, no inline images, and the buffer can be snapshotted */
    canUnload (): boolean
    canSnapshot (): boolean
    statusShown (): boolean
    /** Resolves once xterm has parsed every write so far */
    drain (): Promise<void>
    /** Captures the buffer into `unloaded`, then swaps xterm for a stand-in */
    release (unloaded: UnloadedTerminal): void
    /** Disposes the stand-in and creates a configured xterm of this size */
    recreate (cols: number, rows: number): Terminal
    setReplaying (replaying: boolean): void
    /** Opens the replayed xterm and brings back its view */
    restore (xterm: Terminal, unloaded: UnloadedTerminal): void
    write (data: string): void
    bell (): void
    title (title: string): void
    alternateScreen (active: boolean): void
    programStatusEnabled (): boolean
    element (): HTMLElement|undefined
    resized (cols: number, rows: number): void
}

/** Unloads a hidden XTermFrontend's xterm and loads it again: see XTermFrontend.unload() */
export class XtermUnloader {
    current?: UnloadedTerminal
    stats: UnloadStats = { unloads: 0, loads: 0, lastUnloadMs: 0, lastLoadMs: 0, snapshotSize: 0 }
    private reUnload = new ReUnloadTimer(() => this.unload())

    constructor (private host: UnloadHost) { }

    async unload (): Promise<boolean> {
        if (this.current || !this.host.canUnload()) {
            return false
        }
        // The records live in the addon, which goes with xterm: keep a shown status up to date
        if (this.host.statusShown()) {
            this.reUnload.heldByStatus = true
            return false
        }
        const xterm = this.host.xterm()
        const unloaded = new UnloadedTerminal(xterm.cols, xterm.rows, this.host.pinned())
        this.current = unloaded
        // Writes from now on are queued: let xterm parse the ones it already has
        await this.host.drain()
        if (this.current !== unloaded) {
            // reactivate() or destroy() came first
            return false
        }
        if (this.host.disposed() || !this.host.canSnapshot()) {
            this.cancel(unloaded)
            return false
        }

        const started = performance.now()
        this.host.release(unloaded)
        unloaded.phase = 'unloaded'
        for (const item of unloaded.pending) {
            if (typeof item === 'string') {
                this.scan(unloaded, item)
            }
        }
        this.stats.unloads++
        this.stats.lastUnloadMs = performance.now() - started
        this.stats.snapshotSize = unloaded.snapshot!.size
        return true
    }

    /** Re-creates an unloaded terminal from its snapshot and the output since */
    load (): Promise<void> {
        const unloaded = this.current
        if (!unloaded) {
            return Promise.resolve()
        }
        if (unloaded.phase === 'draining') {
            this.cancel(unloaded)
            return Promise.resolve()
        }
        unloaded.loading ??= this.recreate(unloaded)
        return unloaded.loading
    }

    queue (unloaded: UnloadedTerminal, item: PendingOutput): void {
        unloaded.push(item)
        if (typeof item !== 'string') {
            return
        }
        if (unloaded.phase === 'draining') {
            // Scanned once the snapshot is taken
            return
        }
        this.scan(unloaded, item)
        if (unloaded.phase === 'unloaded' && unloaded.overflowing) {
            // Parse it rather than hold on to more; unload again if the tab stays hidden
            this.loadAndReUnload()
        }
    }

    /** FitAddon.proposeDimensions() for an unloaded terminal: the program sees resizes as before */
    resize (): void {
        const unloaded = this.current
        const element = this.host.element()
        const size = element ? unloaded?.proposeSize(element) : undefined
        if (!unloaded || !size) {
            return
        }
        const { cols, rows } = size
        if (cols !== unloaded.cols || rows !== unloaded.rows) {
            unloaded.cols = cols
            unloaded.rows = rows
            this.queue(unloaded, { cols, rows })
            this.host.resized(cols, rows)
        }
    }

    programStatusChanged (status: TabStatus|null): void {
        this.reUnload.programStatusChanged(status)
    }

    cancelReUnload (): void {
        this.reUnload.cancel()
    }

    dispose (): void {
        this.reUnload.cancel()
        this.current = undefined
    }

    private async recreate (unloaded: UnloadedTerminal): Promise<void> {
        const started = performance.now()
        const snapshot = unloaded.snapshot!
        unloaded.phase = 'loading'
        const xterm = this.host.recreate(snapshot.cols, snapshot.rows)
        this.host.setReplaying(true)
        try {
            await unloaded.replay(xterm)
        } finally {
            this.host.setReplaying(false)
        }
        if (this.current !== unloaded || this.host.disposed()) {
            return
        }
        // Writes go to xterm again once this is unset, so everything until then is synchronous
        unloaded.flush(xterm)
        this.current = undefined
        this.host.restore(xterm, unloaded)
        this.stats.loads++
        this.stats.lastLoadMs = performance.now() - started
    }

    /** unload() didn't get past draining: hand xterm what was queued */
    private cancel (unloaded: UnloadedTerminal): void {
        this.current = undefined
        for (const item of unloaded.pending) {
            if (typeof item === 'string') {
                this.host.write(item)
            } else if (typeof item === 'function') {
                item(this.host.xterm())
            }
        }
    }

    /** Loads a hidden terminal to parse its output, and unloads it again if the tab stays hidden */
    private loadAndReUnload (): void {
        this.load().then(() => {
            if (!this.host.disposed() && !this.current) {
                this.reUnload.schedule()
            }
        })
    }

    /** Reports the bells and titles in output that isn't parsed yet */
    private scan (unloaded: UnloadedTerminal, data: string): void {
        const scanner = unloaded.scanner
        if (!scanner) {
            return
        }
        const wasAlternate = scanner.modes.alternateScreen
        const { bells, title, programStatus } = scanner.feed(data)
        if (bells) {
            this.host.bell()
        }
        if (title !== undefined) {
            this.host.title(title)
        }
        if (scanner.modes.alternateScreen !== wasAlternate) {
            this.host.alternateScreen(scanner.modes.alternateScreen)
        }
        if (programStatus && this.host.programStatusEnabled() && unloaded.phase === 'unloaded') {
            // Only the addon parses reports and answers the query: let it, while the tab is hidden
            this.loadAndReUnload()
        }
    }
}
