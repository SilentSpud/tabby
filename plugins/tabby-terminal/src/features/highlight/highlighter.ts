import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import { CompiledRule, CompiledTableRule, matchTableRow } from './rules'
import { RowSpan, matchLine, readLogicalLine, spansToRows } from './scanner'
import { TableLine, TableParser, tableKey } from './table'

/** Scanning work per animation frame; the rest waits for the next one */
export const FRAME_BUDGET_MS = 6
/** One rule on one line taking longer than this is switched off for the tab */
export const RULE_BUDGET_MS = 20
/** How long output must stop scrolling a screenful per frame before it is highlighted */
export const SETTLE_MS = 100
/** How far above the scanned rows to look for the header of a table they are in */
export const TABLE_LOOKBACK = 256

interface Entry {
    /** Marks the logical line's first row; follows it as the buffer scrolls */
    start: IMarker
    /** The line's text, and its table's header where it is in one */
    text: string
    cols: number
    markers: IMarker[]
    decorations: { decoration: IDecoration, span: RowSpan }[]
}

/**
 * Highlights rule matches in one xterm.js terminal with decorations, so output bytes,
 * escape sequences and copied text are untouched. Only rows xterm re-renders (the
 * viewport) are scanned, after the output is parsed, which keeps the cost out of the
 * output path and lets matches span chunk boundaries and wrapped rows.
 */
export class Highlighter {
    private rules: CompiledRule[] = []
    private tableRules: CompiledTableRule[] = []
    private alternateScreen = true
    private entries = new Set<Entry>()
    private dirty = new Set<number>()
    private scheduled = false
    /** Lines scrolled since the last scan */
    private scrolled = 0
    private settleTimer: ReturnType<typeof setTimeout>|null = null
    private subscriptions: IDisposable[] = []
    private disposed = false

    constructor (
        private xterm: Terminal,
        /** Called once per rule that hit {@link RULE_BUDGET_MS} and was switched off */
        private onSlowRule: (rule: CompiledRule) => void = () => null,
        private schedule: (fn: () => void) => void = fn => requestAnimationFrame(fn),
    ) { }

    setRules (rules: CompiledRule[], alternateScreen: boolean, tableRules: CompiledTableRule[] = []): void {
        this.rules = rules
        this.tableRules = tableRules
        this.alternateScreen = alternateScreen
        this.clear()
        const active = rules.length || tableRules.length
        if (active && !this.subscriptions.length) {
            this.subscriptions = [
                this.xterm.onRender(({ start, end }) => this.markRows(start, end)),
                this.xterm.onScroll(() => this.scrolled++),
                this.xterm.buffer.onBufferChange(() => {
                    // Markers belong to the buffer that was active
                    this.clear()
                    this.markRows(0, this.xterm.rows - 1)
                }),
            ]
        } else if (!active) {
            this.unsubscribe()
        }
        this.markRows(0, this.xterm.rows - 1)
    }

    /** Scans pending rows now instead of on the next frame (tests, probes) */
    flush (): void {
        while (this.dirty.size) {
            this.pump(Infinity)
        }
    }

    dispose (): void {
        this.disposed = true
        this.unsubscribe()
        this.clear()
    }

    private unsubscribe () {
        if (this.settleTimer) {
            clearTimeout(this.settleTimer)
            this.settleTimer = null
        }
        for (const s of this.subscriptions) {
            s.dispose()
        }
        this.subscriptions = []
    }

    private clear () {
        for (const entry of this.entries) {
            this.disposeEntry(entry)
        }
        this.entries.clear()
        this.dirty.clear()
    }

    private markRows (start: number, end: number) {
        if (!this.rules.length && !this.tableRules.length || this.disposed) {
            return
        }
        const top = this.xterm.buffer.active.viewportY
        for (let row = start; row <= end; row++) {
            this.dirty.add(top + row)
        }
        this.requestPump()
    }

    private requestPump () {
        if (!this.scheduled) {
            this.scheduled = true
            this.schedule(() => {
                this.scheduled = false
                if (!this.disposed) {
                    this.pump(FRAME_BUDGET_MS)
                }
            })
        }
    }

    private pump (budgetMs: number) {
        const buffer = this.xterm.buffer.active
        const rows = [...this.dirty].sort((a, b) => a - b)
        this.dirty.clear()
        if (buffer.type === 'alternate' && !this.alternateScreen) {
            return
        }
        // Each decoration's marker is updated on every scrolled line and each new one re-renders,
        // which halved `yes` throughput; a screen replaced within a frame can't be read anyway
        const scrolled = this.scrolled
        this.scrolled = 0
        if (scrolled >= this.xterm.rows) {
            this.clear()
            this.settleTimer ??= setTimeout(() => {
                this.settleTimer = null
                this.markRows(0, this.xterm.rows - 1)
            }, SETTLE_MS)
            return
        }

        const byLine = new Map<number, Entry>()
        for (const entry of this.entries) {
            if (entry.start.isDisposed) {
                this.disposeEntry(entry)
            } else {
                byLine.set(entry.start.line, entry)
            }
        }

        const deadline = performance.now() + budgetMs
        const tables = this.tableRules.length && rows.length ? this.scanTables(rows[0], rows[rows.length - 1]) : null
        const seen = new Set<number>()
        for (let i = 0; i < rows.length; i++) {
            if (performance.now() > deadline) {
                for (const row of rows.slice(i)) {
                    this.dirty.add(row)
                }
                this.requestPump()
                break
            }
            const line = readLogicalLine(buffer, rows[i])
            if (!line || seen.has(line.startRow)) {
                continue
            }
            seen.add(line.startRow)

            const table = tables?.get(line.startRow)
            const key = table ? `${line.text}\n${tableKey(table.table)}` : line.text
            const existing = byLine.get(line.startRow)
            if (existing && existing.text === key && existing.cols === this.xterm.cols) {
                continue
            }
            // Includes entries of rows that a reflow has since joined into this line
            for (let r = line.startRow; r <= line.endRow; r++) {
                const stale = byLine.get(r)
                if (stale) {
                    this.disposeEntry(stale)
                    byLine.delete(r)
                }
            }

            const { spans, slow } = matchLine(this.rules, line.text, RULE_BUDGET_MS)
            if (slow.length) {
                this.rules = this.rules.filter(r => !slow.includes(r))
                slow.forEach(r => this.onSlowRule(r))
            }
            if (table) {
                spans.push(...matchTableRow(this.tableRules, table))
            }
            if (!spans.length) {
                continue
            }

            const entry = this.decorate(line.startRow, spansToRows(line, spans, buffer))
            if (entry) {
                entry.text = key
                byLine.set(line.startRow, entry)
            }
        }
        this.prune()
    }

    /**
     * Runs the table parser from the last blank line above `first` (tables have none inside, so
     * nothing before it matters) down to `last`, and returns the table lines by their first row.
     */
    private scanTables (first: number, last: number): Map<number, TableLine> {
        const buffer = this.xterm.buffer.active
        const result = new Map<number, TableLine>()
        let start = readLogicalLine(buffer, first)?.startRow ?? first
        for (let n = 0; n < TABLE_LOOKBACK && start > 0; n++) {
            const prev = readLogicalLine(buffer, start - 1)
            if (!prev?.text.trim()) {
                break
            }
            start = prev.startRow
        }
        const parser = new TableParser({
            isHeader: headers => this.tableRules.some(rule => headers.some(h => rule.column.test(h))),
        })
        for (let row = start; row <= last;) {
            const line = readLogicalLine(buffer, row)
            if (!line) {
                break
            }
            const parsed = parser.push(line.text)
            if (parsed) {
                result.set(line.startRow, parsed)
            }
            row = line.endRow + 1
        }
        return result
    }

    private decorate (startRow: number, spans: RowSpan[]): Entry|null {
        const buffer = this.xterm.buffer.active
        const cursor = buffer.baseY + buffer.cursorY
        const markers = new Map<number, IMarker>()
        const markerAt = (row: number) => {
            let marker = markers.get(row)
            if (!marker) {
                marker = this.xterm.registerMarker(row - cursor)
                markers.set(row, marker)
            }
            return marker
        }
        const start = markerAt(startRow)
        if (!start) {
            return null
        }
        const entry: Entry = { start, text: '', cols: this.xterm.cols, markers: [], decorations: [] }
        // xterm gives a cell the colours of the last decoration registered on it, so the
        // first rule in the list goes last
        spans.sort((a, b) => b.rule.index - a.rule.index)
        for (const span of spans) {
            const decoration = this.xterm.registerDecoration({
                marker: markerAt(span.row),
                x: span.col,
                width: span.width,
                foregroundColor: span.rule.foreground,
                backgroundColor: span.rule.background,
                layer: 'bottom',
            })
            if (decoration) {
                entry.decorations.push({ decoration, span })
            }
        }
        entry.markers = [...markers.values()]
        this.entries.add(entry)
        return entry
    }

    /** Drops decorations far outside the viewport; they're rescanned when scrolled back to */
    private prune () {
        const buffer = this.xterm.buffer.active
        const rows = this.xterm.rows
        const top = buffer.viewportY - rows
        const bottom = buffer.viewportY + rows * 2
        for (const entry of this.entries) {
            if (entry.start.isDisposed || entry.start.line < top || entry.start.line > bottom) {
                this.disposeEntry(entry)
            }
        }
    }

    private disposeEntry (entry: Entry) {
        for (const d of entry.decorations) {
            d.decoration.dispose()
        }
        for (const m of entry.markers) {
            m.dispose()
        }
        this.entries.delete(entry)
    }

    /** Decorated cells in registration order, for tests */
    debugSpans (): { row: number, col: number, width: number, foreground?: string, background?: string }[] {
        const result: ReturnType<Highlighter['debugSpans']> = []
        for (const entry of this.entries) {
            for (const { decoration, span } of entry.decorations) {
                result.push({ row: decoration.marker.line, col: span.col, width: span.width, foreground: span.rule.foreground, background: span.rule.background })
            }
        }
        return result
    }

    /** {@link debugSpans} sorted by position */
    debugSortedSpans (): ReturnType<Highlighter['debugSpans']> {
        const result = this.debugSpans()
        return result.sort((a, b) => a.row - b.row || a.col - b.col)
    }
}
