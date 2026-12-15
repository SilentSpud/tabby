/**
 * Finds tables in terminal output, one line at a time, and splits their rows into cells.
 * Pure: no xterm, no DOM. Three formats are recognised:
 *
 * - `box`: `+----+----+` / `┌────┬────┐` borders with `| a | b |` rows, and Markdown's
 *   `| a | b |` header over `|---|---|`
 * - `dashed`: a header line over `-----  -----` (or one long `-----`), columns aligned below
 * - `aligned`: whitespace-aligned columns with no separator (`ps`, `ipmitool sdr elist`). Any
 *   line could be such a header, so these need {@link TableParserOptions.isHeader} to say which
 *
 * A table ends at a blank line or at a line that doesn't fit it.
 */

export type TableFormat = 'box'|'dashed'|'aligned'

export interface TableInfo {
    format: TableFormat
    headers: string[]
    /**
     * Aligned headers are split at every space, as `PID TTY` are two columns but `Serial Number`
     * one can't be told apart. Where words were 2+ spaces from their neighbours, the first
     * word's column also answers to the whole group's text (`Serial Number`)
     */
    aliases?: (string|null)[]
}

/** A cell's trimmed text and where it is in the line (UTF-16 offsets, end exclusive) */
export interface TableCell {
    column: number
    start: number
    end: number
    text: string
}

export type TableLine =
    | { kind: 'header', table: TableInfo, cells: TableCell[] }
    | { kind: 'border', table: TableInfo }
    | { kind: 'row', table: TableInfo, cells: TableCell[] }

export interface TableParserOptions {
    /** Whether a line split into these header names starts a whitespace-aligned table */
    isHeader?: (headers: string[]) => boolean
}

interface Span {
    start: number
    end: number
}

interface Column extends Span {
    name: string
    /** Columns of one header group (words 2+ spaces from the next) may share a cell */
    group: number
}

/** More than this is a line of text, not a header */
export const MAX_COLUMNS = 64

const VERTICAL = '|│┃║'
const HORIZONTAL = '-=─━═'
const JUNCTIONS = '+┌┐└┘├┤┬┴┼┏┓┗┛┣┫┳┻╋╔╗╚╝╠╣╦╩╬╒╕╘╛╞╡╤╧╪╓╖╙╜╟╢╥╨╫:'
const BORDER_CHARS = new Set([...VERTICAL, ...HORIZONTAL, ...JUNCTIONS, ' '])
const DASH_LINE = /^\s*[-=─━═]{2,}(?:\s+[-=─━═]{2,})*\s*$/

/** The dash groups of a `-----  -----` line, or null */
export function dashGroups (line: string): Span[]|null {
    if (!DASH_LINE.test(line)) {
        return null
    }
    const groups: Span[] = []
    for (const m of line.matchAll(/[-=─━═]+/g)) {
        groups.push({ start: m.index, end: m.index + m[0].length })
    }
    return groups
}

/** `+----+----+`, `├────┼────┤`, `|---|:---:|` */
export function isBoxBorder (line: string): boolean {
    let horizontal = 0
    let structural = false
    for (const c of line) {
        if (!BORDER_CHARS.has(c)) {
            return false
        }
        if (HORIZONTAL.includes(c)) {
            horizontal++
        } else if (c !== ' ' && c !== ':') {
            structural = true
        }
    }
    return structural && horizontal >= 2
}

function trimmedCell (line: string, start: number, end: number, column: number): TableCell {
    while (start < end && line[start] === ' ') {
        start++
    }
    while (end > start && line[end - 1] === ' ') {
        end--
    }
    return { column, start, end, text: line.slice(start, end) }
}

/** The cells of a `| a | b |` row, or null when the line isn't one */
export function splitPipeRow (line: string): TableCell[]|null {
    const first = line.search(/\S/)
    if (first < 0 || !VERTICAL.includes(line[first])) {
        return null
    }
    const separators: number[] = []
    for (let i = first; i < line.length; i++) {
        if (VERTICAL.includes(line[i])) {
            separators.push(i)
        }
    }
    const trailing = line.slice(separators[separators.length - 1] + 1).trim()
    if (trailing) {
        separators.push(line.length)
    }
    if (separators.length < 2 || separators.length > MAX_COLUMNS + 1) {
        return null
    }
    const cells: TableCell[] = []
    for (let i = 0; i + 1 < separators.length; i++) {
        cells.push(trimmedCell(line, separators[i] + 1, separators[i + 1], i))
    }
    return cells
}

/** Runs of non-space text separated by at least `gap` spaces */
function words (line: string, gap: number): Span[] {
    const result: Span[] = []
    const re = gap === 1 ? /\S+/g : /\S+(?: \S+)*/g
    for (const m of line.matchAll(re)) {
        result.push({ start: m.index, end: m.index + m[0].length })
    }
    return result
}

/** A column per header word, grouped by the 2+ space gaps between them */
export function headerColumns (line: string): Column[] {
    const groups = words(line, 2)
    return words(line, 1).map(s => ({
        ...s,
        name: line.slice(s.start, s.end),
        group: groups.findIndex(g => g.start <= s.start && s.end <= g.end),
    }))
}

function aliasesOf (line: string, columns: Column[]): (string|null)[] {
    return columns.map((c, i) => {
        if (columns[i - 1]?.group === c.group || columns[i + 1]?.group !== c.group) {
            return null
        }
        const last = columns.filter(x => x.group === c.group).pop()!
        return line.slice(c.start, last.end)
    })
}

function columnsFromDashes (header: string, groups: Span[]): Column[] {
    return groups.map((g, i) => {
        const nameEnd = i + 1 < groups.length ? groups[i + 1].start : Math.max(header.length, g.end)
        return { ...g, name: header.slice(g.start, nameEnd).trim(), group: i }
    })
}

// `user@host:~$`, `[root@blade1 ~]#`, `PS C:\>`: the shell is back, the table is over
const PROMPT = /^\s*(?:\[?[\w.-]+@[\w.-]+|PS [A-Za-z]:\\[^>]*>)/

/**
 * Splits a row of an aligned or dashed table by where its words sit under the columns. A word
 * belongs to the column it overlaps most, or else the nearest (left on a tie). `strict`: a word
 * across two header groups means the line isn't a row (aligned tables, whose column spans are
 * just the header words), and null is returned.
 */
export function splitAlignedRow (line: string, columns: Column[], strict: boolean): TableCell[]|null {
    const byColumn = new Map<number, Span>()
    for (const word of words(line, 1)) {
        let best = -1
        let bestOverlap = 0
        const groups = new Set<number>()
        let nearest = -1
        let nearestDistance = Infinity
        columns.forEach((col, i) => {
            const overlap = Math.min(word.end, col.end) - Math.max(word.start, col.start)
            if (overlap > 0) {
                groups.add(col.group)
                if (overlap > bestOverlap) {
                    best = i
                    bestOverlap = overlap
                }
            }
            const distance = word.end <= col.start ? col.start - word.end : word.start - col.end
            if (distance < nearestDistance) {
                nearest = i
                nearestDistance = distance
            }
        })
        if (strict && groups.size > 1) {
            return null
        }
        const column = best >= 0 ? best : nearest
        const span = byColumn.get(column)
        byColumn.set(column, span ? { start: span.start, end: word.end } : { ...word })
    }
    if (!byColumn.size) {
        return null
    }
    return [...byColumn.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([column, span]) => trimmedCell(line, span.start, span.end, column))
}

interface State {
    info: TableInfo
    /** Aligned and dashed tables */
    columns: Column[]
    /** Box table: the top border was seen, the header is next */
    headerPending: boolean
    rows: number
}

interface Previous {
    text: string
    pipe: TableCell[]|null
    separator: boolean
}

/**
 * Tracks tables across lines fed in order. `push()` returns what the line is in the current
 * table, or null outside one. A header that is only known by the separator under it (Markdown,
 * dashed tables) is reported with that separator, as a `border` of the new table.
 */
export class TableParser {
    private state: State|null = null
    private prev: Previous|null = null

    constructor (private options: TableParserOptions = {}) { }

    /** The table the last line was part of */
    get table (): TableInfo|null {
        return this.state?.info ?? null
    }

    reset (): void {
        this.state = null
        this.prev = null
    }

    push (line: string): TableLine|null {
        if (!line.trim()) {
            this.reset()
            return null
        }
        const dashes = dashGroups(line)
        const border = !dashes && isBoxBorder(line)
        const pipe = !dashes && !border ? splitPipeRow(line) : null

        let result = this.continueTable(line, dashes, border, pipe)
        if (!result && !this.state) {
            result = this.startTable(line, dashes, border, pipe)
        }
        this.prev = { text: line, pipe, separator: !!dashes || border }
        return result
    }

    private continueTable (line: string, dashes: Span[]|null, border: boolean, pipe: TableCell[]|null): TableLine|null {
        const state = this.state
        if (!state) {
            return null
        }
        const table = state.info
        if (table.format === 'box') {
            if (border) {
                return { kind: 'border', table }
            }
            if (pipe) {
                if (state.headerPending) {
                    state.headerPending = false
                    table.headers = pipe.map(c => c.text)
                    return { kind: 'header', table, cells: pipe }
                }
                state.rows++
                return { kind: 'row', table, cells: pipe }
            }
        } else if (dashes) {
            if (table.format === 'dashed' || state.rows > 0) {
                return { kind: 'border', table }
            }
            // An aligned header turns out to have a dashed separator: start over as dashed
        } else if (!border && !pipe && !PROMPT.test(line)) {
            const cells = splitAlignedRow(line, state.columns, table.format === 'aligned')
            if (cells) {
                state.rows++
                return { kind: 'row', table, cells }
            }
        }
        this.state = null
        return null
    }

    private startTable (line: string, dashes: Span[]|null, border: boolean, pipe: TableCell[]|null): TableLine|null {
        const prev = this.prev
        if (border) {
            if (prev?.pipe) {
                const info: TableInfo = { format: 'box', headers: prev.pipe.map(c => c.text) }
                this.state = { info, columns: [], headerPending: false, rows: 0 }
            } else {
                this.state = { info: { format: 'box', headers: [] }, columns: [], headerPending: true, rows: 0 }
            }
            return { kind: 'border', table: this.state.info }
        }
        if (dashes) {
            if (!prev || prev.pipe || prev.separator) {
                return null
            }
            const columns = dashes.length >= 2 ? columnsFromDashes(prev.text, dashes) : headerColumns(prev.text)
            if (columns.length < 2 || columns.length > MAX_COLUMNS) {
                return null
            }
            const info: TableInfo = { format: 'dashed', headers: columns.map(c => c.name) }
            if (dashes.length < 2) {
                info.aliases = aliasesOf(prev.text, columns)
            }
            this.state = { info, columns, headerPending: false, rows: 0 }
            return { kind: 'border', table: info }
        }
        if (!pipe && this.options.isHeader) {
            const columns = headerColumns(line)
            const aliases = aliasesOf(line, columns)
            const names = [...columns.map(c => c.name), ...aliases.filter((a): a is string => !!a)]
            if (columns.length >= 2 && columns.length <= MAX_COLUMNS && !PROMPT.test(line) && this.options.isHeader(names)) {
                const info: TableInfo = { format: 'aligned', headers: columns.map(c => c.name), aliases }
                this.state = { info, columns, headerPending: false, rows: 0 }
                return {
                    kind: 'header',
                    table: info,
                    cells: columns.map((c, i) => ({ column: i, start: c.start, end: c.end, text: c.name })),
                }
            }
        }
        return null
    }
}

// CSI, OSC (BEL or ST terminated), charset selection and keypad modes
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[=>]/g

/**
 * Feeds raw output chunks to a {@link TableParser}: lines are completed across chunks, escape
 * sequences dropped and a line redrawn after `\r` reduced to what is left on screen.
 */
export class TableStream {
    private partial = ''

    constructor (public parser = new TableParser()) { }

    /** The lines completed by this chunk, with what each one is */
    write (chunk: string): { line: string, result: TableLine|null }[] {
        const parts = (this.partial + chunk).split('\n')
        this.partial = parts.pop()!
        return parts.map(raw => this.line(raw))
    }

    /** Ends the last line even without a line break */
    end (): { line: string, result: TableLine|null }[] {
        const rest = this.partial
        this.partial = ''
        return rest ? [this.line(rest)] : []
    }

    private line (raw: string) {
        const clean = raw.replace(ESCAPES, '').replace(/\r+$/, '')
        const line = clean.slice(clean.lastIndexOf('\r') + 1)
        return { line, result: this.parser.push(line) }
    }
}

/** A stable description of a table, to tell whether a line's context changed */
export function tableKey (table: TableInfo): string {
    return JSON.stringify([table.format, table.headers, table.aliases ?? null])
}

/** The columns whose header (or header group, see {@link TableInfo.aliases}) matches */
export function matchingColumns (table: TableInfo, header: RegExp): number[] {
    const result: number[] = []
    table.headers.forEach((name, i) => {
        const alias = table.aliases?.[i]
        if (header.test(name) || alias && header.test(alias)) {
            result.push(i)
        }
    })
    return result
}

/** The first number in a cell: `72 C` is 72, `1,200 RPM` 1200, `-3.5dB` -3.5; null if there is none */
export function extractNumber (text: string): number|null {
    const m = /(?:(?<![\w.])[-+])?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?/.exec(text)
    return m ? parseFloat(m[0].replace(/,/g, '')) : null
}
