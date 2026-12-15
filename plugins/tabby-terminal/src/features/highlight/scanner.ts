import type { IBuffer, IBufferCell } from '@xterm/xterm'
import { CompiledRule, MatchSpan, RuleStyle, matchRule } from './rules'

/** A run of matched cells on one buffer row */
export interface RowSpan {
    row: number
    col: number
    width: number
    rule: RuleStyle
}

/** A wrapped line, rows `startRow..endRow` joined into its text */
export interface LogicalLine {
    startRow: number
    endRow: number
    text: string
    /** Per row: where its text starts in `text`, and per character the cell column (null: column = offset) */
    rows: { row: number, offset: number, cols: Int32Array|null }[]
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/

/** Longest wrapped line matched as a whole; each row of a longer one is matched on its own */
export const MAX_LOGICAL_ROWS = 64

let scratchCell: IBufferCell|undefined

/**
 * Reads the logical line containing `row`, i.e. the row plus the rows it wraps from and
 * into. Text comes from the parsed cells, so escape sequences never reach the matcher.
 * Every row of a line resolves to the same span of rows, so their results don't overlap.
 */
export function readLogicalLine (buffer: IBuffer, row: number): LogicalLine|null {
    if (!buffer.getLine(row)) {
        return null
    }
    let startRow = row
    while (startRow > 0 && buffer.getLine(startRow)?.isWrapped && row - startRow < MAX_LOGICAL_ROWS) {
        startRow--
    }
    let endRow = row
    while (buffer.getLine(endRow + 1)?.isWrapped && endRow - startRow < MAX_LOGICAL_ROWS) {
        endRow++
    }
    if (buffer.getLine(startRow)?.isWrapped || buffer.getLine(endRow + 1)?.isWrapped) {
        startRow = endRow = row
    }
    let text = ''
    const rows: LogicalLine['rows'] = []
    for (let r = startRow; r <= endRow; r++) {
        const line = buffer.getLine(r)!
        // Trailing blanks are padding only where the line ends
        const lineEnds = !buffer.getLine(r + 1)?.isWrapped
        const rowText = line.translateToString(lineEnds)
        if (PRINTABLE_ASCII.test(rowText)) {
            rows.push({ row: r, offset: text.length, cols: null })
            text += rowText
            continue
        }
        // Wide characters take two cells and astral ones two UTF-16 units, so map each unit to its cell
        const cols: number[] = []
        let part = ''
        for (let x = 0; x < line.length; x++) {
            scratchCell = line.getCell(x, scratchCell)
            if (!scratchCell || scratchCell.getWidth() === 0) {
                continue
            }
            const chars = scratchCell.getChars() || ' '
            for (let k = 0; k < chars.length; k++) {
                cols.push(x)
            }
            part += chars
        }
        if (lineEnds) {
            const trimmed = part.trimEnd()
            cols.length = trimmed.length
            part = trimmed
        }
        rows.push({ row: r, offset: text.length, cols: Int32Array.from(cols) })
        text += part
    }
    return { startRow, endRow, text, rows }
}

/** The cell of character `index`, and how many cells it takes */
function cellAt (line: LogicalLine, rowIndex: number, index: number, buffer: IBuffer): { col: number, width: number } {
    const row = line.rows[rowIndex]
    if (!row.cols) {
        return { col: index - row.offset, width: 1 }
    }
    const col = row.cols[index - row.offset]
    scratchCell = buffer.getLine(row.row)?.getCell(col, scratchCell)
    return { col, width: Math.max(1, scratchCell?.getWidth() ?? 1) }
}

/** Splits character spans into per-row cell spans */
export function spansToRows (line: LogicalLine, spans: MatchSpan[], buffer: IBuffer): RowSpan[] {
    const result: RowSpan[] = []
    for (const span of spans) {
        for (let i = 0; i < line.rows.length; i++) {
            const row = line.rows[i]
            const rowEnd = i + 1 < line.rows.length ? line.rows[i + 1].offset : line.text.length
            const start = Math.max(span.start, row.offset)
            const end = Math.min(span.end, rowEnd)
            if (start >= end) {
                continue
            }
            const first = cellAt(line, i, start, buffer)
            const last = cellAt(line, i, end - 1, buffer)
            result.push({ row: row.row, col: first.col, width: last.col + last.width - first.col, rule: span.rule })
        }
    }
    return result
}

/**
 * Matches every rule against a logical line. Returns the spans, and the rules that took
 * longer than `ruleBudgetMs` (their matches on this line are dropped).
 */
export function matchLine (rules: CompiledRule[], text: string, ruleBudgetMs = Infinity): { spans: MatchSpan[], slow: CompiledRule[] } {
    const spans: MatchSpan[] = []
    const slow: CompiledRule[] = []
    for (const rule of rules) {
        const ruleSpans: MatchSpan[] = []
        if (matchRule(rule, text, ruleSpans, performance.now() + ruleBudgetMs)) {
            spans.push(...ruleSpans)
        } else {
            slow.push(rule)
        }
    }
    return { spans, slow }
}
