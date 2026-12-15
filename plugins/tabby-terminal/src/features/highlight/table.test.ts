import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { Highlighter } from './highlighter'
import { AnyHighlightRule, TableHighlightRule, compileRules, compileTableRules, matchTableRow } from './rules'
import { parseRulesDocument, serializeRules } from './storage'
import {
    TableLine, TableParser, TableStream, dashGroups, extractNumber, headerColumns, isBoxBorder, matchingColumns, splitPipeRow,
} from './table'

const RED = '#c62828'
const YELLOW = '#f9a825'
const BLUE = '#1565c0'

/** An enclosure manager listing its blades over SSH */
const BLADES = [
    'enclosure-01> show server list',
    '',
    '+------+--------------+---------------+-------+--------+----------+',
    '| Bay  | Model        | Serial Number | Power | Temp   | Fan      |',
    '+------+--------------+---------------+-------+--------+----------+',
    '| 1    | BL460c Gen10 | CZ28470A1B    | On    | 58 C   | 5400 RPM |',
    '| 2    | BL460c Gen10 | CZ28470A2C    | On    | 71 C   | 6800 RPM |',
    '| 3    | BL460c Gen9  | CZ27110F3D    | On    | 86 C   | 9200 RPM |',
    '| 4    | (empty)      |               | Off   | N/A    | 0 RPM    |',
    '| 5    | BL660c Gen10 | CZ28490K5E    | On    | 64.5 C | 1,200 RPM|',
    '+------+--------------+---------------+-------+--------+----------+',
    'enclosure-01> ',
]

const TEMP_RULE: TableHighlightRule = {
    type: 'table',
    column: '^temp',
    conditions: [
        { op: '>', value: 80, foreground: '#ffffff', background: RED },
        { op: '>', value: 65, background: YELLOW },
    ],
}

const FAN_RULE: TableHighlightRule = {
    type: 'table',
    column: 'fan',
    conditions: [
        { op: 'regex', pattern: '^0 RPM$', background: RED },
        { op: '<', value: 2000, background: YELLOW },
        { op: 'between', value: 9000, max: 20000, foreground: BLUE },
    ],
}

function parse (lines: string[], options?: ConstructorParameters<typeof TableParser>[0]): (TableLine|null)[] {
    const parser = new TableParser(options)
    return lines.map(line => parser.push(line))
}

function cellsOf (result: TableLine|null): string[]|null {
    return result && result.kind !== 'border' ? result.cells.map(c => c.text) : null
}

/** The text a table rule colours in each line, with the colour */
function highlights (lines: string[], rules: AnyHighlightRule[], options?: ConstructorParameters<typeof TableParser>[0]) {
    const compiled = compileTableRules(rules)
    const parser = new TableParser(options ?? { isHeader: h => compiled.some(r => h.some(x => r.column.test(x))) })
    return lines.flatMap((line, i) => {
        const parsed = parser.push(line)
        return parsed ? matchTableRow(compiled, parsed).map(s => ({ line: i, text: line.slice(s.start, s.end), foreground: s.rule.foreground, background: s.rule.background })) : []
    })
}

describe('table line classification', () => {
    it('recognises borders', () => {
        expect(isBoxBorder('+------+-----+')).toBe(true)
        expect(isBoxBorder('  +======+=====+')).toBe(true)
        expect(isBoxBorder('├──────┼─────┤')).toBe(true)
        expect(isBoxBorder('|---|:---:|')).toBe(true)
        expect(isBoxBorder('-----  -----')).toBe(false)
        expect(isBoxBorder('| a | b |')).toBe(false)
        expect(isBoxBorder('+')).toBe(false)
        expect(isBoxBorder('a + b - c')).toBe(false)
    })

    it('finds dash groups', () => {
        expect(dashGroups('-----  ---  ----')).toEqual([{ start: 0, end: 5 }, { start: 7, end: 10 }, { start: 12, end: 16 }])
        expect(dashGroups('  ========')).toEqual([{ start: 2, end: 10 }])
        expect(dashGroups('--- x ---')).toBeNull()
        expect(dashGroups('-')).toBeNull()
    })

    it('splits pipe rows into trimmed cells with their positions', () => {
        const line = '| 3  | 86 C  |'
        const cells = splitPipeRow(line)!
        expect(cells.map(c => c.text)).toEqual(['3', '86 C'])
        expect(line.slice(cells[1].start, cells[1].end)).toBe('86 C')
        expect(splitPipeRow('│ a │ b │')!.map(c => c.text)).toEqual(['a', 'b'])
        expect(splitPipeRow('| a | b')!.map(c => c.text)).toEqual(['a', 'b'])
        expect(splitPipeRow('plain text')).toBeNull()
        expect(splitPipeRow('|')).toBeNull()
    })

    it('groups header words separated by one space', () => {
        const columns = headerColumns('Bay  Serial Number  Temp')
        expect(columns.map(c => c.name)).toEqual(['Bay', 'Serial', 'Number', 'Temp'])
        expect(columns.map(c => c.group)).toEqual([0, 1, 1, 2])
    })

    it('extracts the first number of a cell', () => {
        expect(extractNumber('72 C')).toBe(72)
        expect(extractNumber('5400 RPM')).toBe(5400)
        expect(extractNumber('1,200 RPM')).toBe(1200)
        expect(extractNumber('64.5°C')).toBe(64.5)
        expect(extractNumber('-3.5 dB')).toBe(-3.5)
        expect(extractNumber('+12V')).toBe(12)
        expect(extractNumber('CPU-1 40')).toBe(1)
        expect(extractNumber('N/A')).toBeNull()
        expect(extractNumber('')).toBeNull()
    })
})

describe('table parser', () => {
    it('follows a box table of blade servers', () => {
        const result = parse(BLADES)
        expect(result.map(r => r?.kind ?? null)).toEqual([
            null, null, 'border', 'header', 'border', 'row', 'row', 'row', 'row', 'row', 'border', null,
        ])
        expect(result[3]!.table.headers).toEqual(['Bay', 'Model', 'Serial Number', 'Power', 'Temp', 'Fan'])
        expect(result[3]!.table.format).toBe('box')
        expect(cellsOf(result[7])).toEqual(['3', 'BL460c Gen9', 'CZ27110F3D', 'On', '86 C', '9200 RPM'])
        expect(cellsOf(result[8])).toEqual(['4', '(empty)', '', 'Off', 'N/A', '0 RPM'])
        const temp = (result[7] as any).cells[4]
        expect(BLADES[7].slice(temp.start, temp.end)).toBe('86 C')
    })

    it('reads unicode box tables', () => {
        const result = parse([
            '┌──────┬───────┐',
            '│ Node │ Load  │',
            '├──────┼───────┤',
            '│ a    │ 0.93  │',
            '└──────┴───────┘',
        ])
        expect(result.map(r => r?.kind)).toEqual(['border', 'header', 'border', 'row', 'border'])
        expect(result[1]!.table.headers).toEqual(['Node', 'Load'])
        expect(cellsOf(result[3])).toEqual(['a', '0.93'])
    })

    it('takes the line above a separator as the header of a Markdown table', () => {
        const result = parse(['| Host | Temp |', '|------|-----:|', '| db1  | 91 C |'])
        expect(result[0]).toBeNull()
        expect(result[1]).toMatchObject({ kind: 'border', table: { format: 'box', headers: ['Host', 'Temp'] } })
        expect(cellsOf(result[2])).toEqual(['db1', '91 C'])
    })

    it('reads dashed tables by their dash groups', () => {
        const lines = [
            'Blade  Serial Number   Temp    Fan Speed',
            '-----  --------------  ------  ---------',
            '1      CZ28470A1B      58 C    5400 RPM',
            '2      CZ28470A2C      105 C   7300 RPM',
        ]
        const result = parse(lines)
        expect(result[1]).toMatchObject({ kind: 'border', table: { format: 'dashed', headers: ['Blade', 'Serial Number', 'Temp', 'Fan Speed'] } })
        expect(cellsOf(result[2])).toEqual(['1', 'CZ28470A1B', '58 C', '5400 RPM'])
        expect(cellsOf(result[3])).toEqual(['2', 'CZ28470A2C', '105 C', '7300 RPM'])
    })

    it('reads a header over one long dash line', () => {
        const result = parse(['NAME     STATUS    TEMP', '========================', 'node-a   ok        41 C'])
        expect(result[1]).toMatchObject({ kind: 'border', table: { format: 'dashed', headers: ['NAME', 'STATUS', 'TEMP'] } })
        expect(cellsOf(result[2])).toEqual(['node-a', 'ok', '41 C'])
    })

    it('needs a hint to take a line for the header of an aligned table', () => {
        const ps = [
            '    PID TTY          TIME CMD',
            '      1 ?        00:00:02 systemd',
            '  12345 pts/0    00:01:10 python3 -m http.server',
        ]
        expect(parse(ps).every(r => r === null)).toBe(true)
        const result = parse(ps, { isHeader: h => h.includes('TIME') })
        expect(result[0]).toMatchObject({ kind: 'header', table: { format: 'aligned', headers: ['PID', 'TTY', 'TIME', 'CMD'] } })
        expect(cellsOf(result[1])).toEqual(['1', '?', '00:00:02', 'systemd'])
        expect(cellsOf(result[2])).toEqual(['12345', 'pts/0', '00:01:10', 'python3 -m http.server'])
    })

    it('ends a table at a blank line, a prompt or a line that doesn\'t fit', () => {
        const isHeader = (h: string[]) => h.includes('Temp')
        expect(parse(['Bay  Temp', '1    40 C', '', '2    90 C'], { isHeader }).map(r => r?.kind ?? null)).toEqual(['header', 'row', null, null])
        expect(parse(['Bay  Temp', '1    40 C', 'root@blade1:~# uptime', ' 10:00 up 3 days'], { isHeader }).map(r => r?.kind ?? null))
            .toEqual(['header', 'row', null, null])
        expect(parse(['Bay  Temp', '1    40 C', 'PS C:\\Users\\me> ls'], { isHeader }).map(r => r?.kind ?? null)).toEqual(['header', 'row', null])
        // A box table ends at the first line that is neither a row nor a border
        expect(parse(['+---+', '| a |', '+---+', 'done', '| b |']).map(r => r?.kind ?? null)).toEqual(['border', 'header', 'border', null, null])
    })

    it('rejects a line whose words cross header groups as an aligned row', () => {
        const result = parse(['Bay   Model   Temp', 'a-very-long-word-here 1'], { isHeader: h => h.includes('Temp') })
        expect(result[1]).toBeNull()
    })

    it('matches a multi-word header group as a whole', () => {
        const result = parse(['Bay  Serial Number  Temp', '1    CZ28470A1B     58 C'], { isHeader: h => h.includes('Serial Number') })
        const table = result[0]!.table
        expect(table.headers).toEqual(['Bay', 'Serial', 'Number', 'Temp'])
        expect(matchingColumns(table, /^serial number$/i)).toEqual([1])
        expect(cellsOf(result[1])).toEqual(['1', 'CZ28470A1B', '58 C'])
        expect((result[1] as any).cells[1].column).toBe(1)
    })

    it('starts over after a table ends', () => {
        const result = parse(['+---+', '| A |', '+---+', '| 1 |', '+---+', '', '+---+', '| B |', '+---+', '| 2 |'])
        expect(result[7]!.table.headers).toEqual(['B'])
        expect(cellsOf(result[9])).toEqual(['2'])
    })
})

describe('streamed output', () => {
    const text = BLADES.join('\r\n') + '\r\n'

    function kinds (results: { result: TableLine|null }[]) {
        return results.map(r => r.result?.kind ?? null)
    }

    it('gives the same result however the output is split into chunks', () => {
        const whole = new TableStream().write(text)
        for (const size of [1, 3, 7, 64]) {
            const stream = new TableStream()
            const results: { line: string, result: TableLine|null }[] = []
            for (let i = 0; i < text.length; i += size) {
                results.push(...stream.write(text.slice(i, i + size)))
            }
            expect(results.map(r => r.line)).toEqual(whole.map(r => r.line))
            expect(kinds(results)).toEqual(kinds(whole))
            expect(results.map(r => cellsOf(r.result))).toEqual(whole.map(r => cellsOf(r.result)))
        }
        expect(whole.map(r => r.line)).toEqual(BLADES.slice(0, -1).concat([BLADES[BLADES.length - 1]]))
    })

    it('strips colours and keeps a line that is not finished yet', () => {
        const stream = new TableStream()
        expect(stream.write('+---+------+\r\n| A | \x1b[1mTemp\x1b[0m |\r\n+---+------+\r\n| 1 | \x1b[31m9')).toHaveLength(3)
        const [row] = stream.write('0 C\x1b[0m |\r\n')
        expect(cellsOf(row.result)).toEqual(['1', '90 C'])
        expect(stream.write('| 2 | 40 C |')).toEqual([])
        expect(cellsOf(stream.end()[0].result)).toEqual(['2', '40 C'])
    })

    it('keeps what a carriage return redraws', () => {
        const stream = new TableStream(new TableParser({ isHeader: h => h.includes('Temp') }))
        const results = stream.write('Bay  Temp\nloading...\r1    77 C\n')
        expect(results[1].line).toBe('1    77 C')
        expect(cellsOf(results[1].result)).toEqual(['1', '77 C'])
    })
})

describe('table rules', () => {
    it('colours blade temperatures by the first condition that holds', () => {
        expect(highlights(BLADES, [TEMP_RULE])).toEqual([
            { line: 6, text: '71 C', foreground: undefined, background: YELLOW },
            { line: 7, text: '86 C', foreground: '#ffffff', background: RED },
        ])
    })

    it('compares numbers, ranges and patterns', () => {
        expect(highlights(BLADES, [FAN_RULE]).map(h => [h.line, h.text, h.foreground ?? h.background])).toEqual([
            [7, '9200 RPM', BLUE],
            [8, '0 RPM', RED],
            [9, '1,200 RPM', YELLOW],
        ])
    })

    it('finds aligned tables by the rules\' column names', () => {
        const lines = [
            '# ipmitool-style sensor listing',
            'Sensor       Reading    Status',
            'CPU1 Temp    82         ok',
            'CPU2 Temp    44         ok',
            '',
            'Bay  Reading',
            '1    99',
        ]
        const rule: TableHighlightRule = { type: 'table', column: '^Reading$', conditions: [{ op: '>=', value: 80, background: RED }] }
        expect(highlights(lines, [rule]).map(h => [h.line, h.text])).toEqual([[2, '82'], [6, '99']])
    })

    it('skips disabled rules, other profiles and invalid conditions', () => {
        const rules: AnyHighlightRule[] = [
            { ...TEMP_RULE, enabled: false },
            { ...TEMP_RULE, profiles: ['ssh:blades'] },
            { type: 'table', column: '(a+)+', conditions: [{ op: '>', value: 1, background: RED }] },
            { type: 'table', column: 'temp', conditions: [{ op: '>', background: RED }, { op: 'regex', pattern: '', background: RED }] },
            { type: 'table', column: 'temp', conditions: [{ op: '>', value: 1 }] },
            { pattern: 'x', background: RED },
        ]
        expect(compileTableRules(rules, 'local')).toEqual([])
        expect(compileTableRules(rules, 'ssh:blades').map(r => r.index)).toEqual([1])
        expect(compileRules(rules).map(r => r.index)).toEqual([5])
    })

    it('round-trips through the rules file and validates conditions', () => {
        const text = serializeRules([TEMP_RULE, FAN_RULE])
        expect(parseRulesDocument(text).rules).toEqual([TEMP_RULE, FAN_RULE])
        const bad = parseRulesDocument(JSON.stringify([
            { type: 'table', column: 'x' },
            { type: 'table', column: 'x', conditions: [{ op: '~', value: 1 }] },
            { type: 'table', column: 'x', conditions: [{ op: '>', value: 'hot' }] },
            { type: 'table', column: 'x', conditions: [{ op: 'between', value: 1 }] },
            { type: 'table', column: 'x', conditions: [{ op: 'regex' }] },
        ]))
        expect(bad.rules).toEqual([])
        expect(bad.problems.map(p => [p.message, p.params?.problem])).toEqual([
            ['"conditions" must be a list', undefined],
            ['Condition {index}: {problem}', '"op" must be one of {ops}'],
            ['Condition {index}: {problem}', '"{field}" must be a number'],
            ['Condition {index}: {problem}', '"{field}" must be a number'],
            ['Condition {index}: {problem}', '"pattern" must be text'],
        ])
    })
})

describe('table highlighting in the terminal', () => {
    function write (term: Terminal, data: string): Promise<void> {
        return new Promise(resolve => term.write(data, resolve))
    }

    async function run (rules: AnyHighlightRule[], chunks: string[], cols = 80, rows = 20) {
        const term = new Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true })
        const h = new Highlighter(term, () => null, () => null)
        for (const chunk of chunks) {
            await write(term, chunk)
        }
        h.setRules(compileRules(rules), true, compileTableRules(rules))
        h.flush()
        return { term, h, spans: h.debugSortedSpans() }
    }

    it('colours the cells of a table streamed in small chunks', async () => {
        const text = BLADES.join('\r\n')
        const chunks: string[] = []
        for (let i = 0; i < text.length; i += 5) {
            chunks.push(text.slice(i, i + 5))
        }
        const { spans } = await run([TEMP_RULE], chunks)
        const col = BLADES[6].indexOf('71 C')
        expect(spans).toEqual([
            { row: 6, col, width: 4, foreground: undefined, background: YELLOW },
            { row: 7, col, width: 4, foreground: '#ffffff', background: RED },
        ])
    })

    it('finds the header of a table whose top has scrolled out of view', async () => {
        const rows = Array.from({ length: 40 }, (_, i) => `| ${String(i).padEnd(3)} | ${String(60 + i % 30).padEnd(4)} C |`)
        const text = ['+-----+--------+', '| Bay | Temp   |', '+-----+--------+', ...rows].join('\r\n')
        const { spans, term } = await run([TEMP_RULE], [text], 40, 10)
        expect(term.buffer.active.viewportY).toBeGreaterThan(30)
        // Only the visible rows are scanned
        expect(spans.length).toBeGreaterThan(0)
        for (const span of spans) {
            const line = term.buffer.active.getLine(span.row)!.translateToString(true)
            const temp = parseInt(line.slice(span.col, span.col + span.width))
            expect(span.background).toBe(temp > 80 ? RED : YELLOW)
        }
    })

    it('leaves text after the table alone', async () => {
        const rule: TableHighlightRule = { type: 'table', column: '^Temp$', conditions: [{ op: '>', value: 0, background: RED }] }
        const { spans } = await run([rule], ['Bay  Temp\r\n1    50 C\r\nroot@host:~# echo 99 99\r\n99   99 99'])
        expect(spans).toEqual([{ row: 1, col: 5, width: 4, foreground: undefined, background: RED }])
    })

    it('lets a text rule higher in the list win over a cell', async () => {
        const { h } = await run([{ pattern: '86', foreground: BLUE }, TEMP_RULE], [BLADES.join('\r\n')])
        const cell = h.debugSpans().filter(s => s.row === 7)
        // Registered last wins in xterm, so the first rule's decoration comes last
        expect(cell.map(s => s.foreground)).toEqual(['#ffffff', BLUE])
    })
})
