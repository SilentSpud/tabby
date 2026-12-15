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

    /** Queues an item; output adds to [[pendingSize]] */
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

    /** Hands xterm what was queued during [[replay]], synchronously */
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
