import { describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { Highlighter, SETTLE_MS } from './highlighter'
import { HighlightRule, checkRegexSafety, compileRule, compileRules, normalizeColor } from './rules'
import { MAX_LOGICAL_ROWS, readLogicalLine } from './scanner'

const RED = '#ff0000'
const BLUE = '#0000ff'

async function terminal (cols = 40, rows = 10): Promise<Terminal> {
    return new Terminal({ cols, rows, allowProposedApi: true })
}

function write (term: Terminal, data: string): Promise<void> {
    return new Promise(resolve => term.write(data, resolve))
}

function highlighter (term: Terminal, rules: HighlightRule[], onSlow = vi.fn()) {
    const h = new Highlighter(term, onSlow, () => null)
    h.setRules(compileRules(rules), true)
    return h
}

/** Writes the chunks one at a time, then scans the screen */
async function feed (term: Terminal, h: Highlighter, ...chunks: string[]) {
    for (const chunk of chunks) {
        await write(term, chunk)
    }
    h.setRules(compileRules(currentRules), true)
    h.flush()
    return h.debugSortedSpans()
}

let currentRules: HighlightRule[] = []

async function spans (rules: HighlightRule[], chunks: string[], cols = 40) {
    currentRules = rules
    const term = await terminal(cols)
    const h = highlighter(term, rules)
    const result = await feed(term, h, ...chunks)
    return { result, term, h }
}

describe('regex safety', () => {
    it.each([
        '(a+)+',
        '(a*)*b',
        '(?:x(a+))+',
        '(a{2})+',
        '(a|aa)+',
        '(\\w|-)*',
        '(a)\\1',
        '(?<x>a)\\k<x>',
    ])('rejects %s', source => {
        expect(checkRegexSafety(source)).not.toBeNull()
    })

    it.each([
        'ERROR',
        '\\b(?:ERROR|FATAL)\\b',
        '(?:foo|bar)+',
        '(?:\\d+\\.){3}\\d+',
        '[a-z]+@[a-z]+\\.com',
        '(ab)+',
        '\\[(?:INFO|WARN)\\]',
        '\\d{4}-\\d{2}-\\d{2}',
        '[(+*]+',
    ])('accepts %s', source => {
        expect(checkRegexSafety(source)).toBeNull()
    })

    it('escapes plain text and reports bad regexes', () => {
        expect(compileRule({ pattern: 'a.b(' })).toBeInstanceOf(RegExp)
        expect((compileRule({ pattern: 'a.b(' }) as RegExp).test('xa.b(')).toBe(true)
        expect(typeof compileRule({ pattern: 'a(', regex: true })).toBe('string')
    })
})

describe('rule compilation', () => {
    it('skips disabled, colourless, invalid and other profiles\' rules', () => {
        const rules: HighlightRule[] = [
            { pattern: 'a', background: RED },
            { pattern: 'b', background: RED, enabled: false },
            { pattern: 'c' },
            { pattern: '(c+)+', regex: true, background: RED },
            { pattern: 'd', background: RED, profiles: ['ssh-1'] },
        ]
        expect(compileRules(rules, 'local').map(r => r.index)).toEqual([0])
        expect(compileRules(rules, 'ssh-1').map(r => r.index)).toEqual([0, 4])
    })

    it('normalizes colours to #rrggbb', () => {
        expect(normalizeColor('#ABC')).toBe('#aabbcc')
        expect(normalizeColor('#11223344')).toBe('#112233')
        expect(normalizeColor('red')).toBeUndefined()
    })
})

describe('highlighter', () => {
    it('matches a keyword split across output chunks', async () => {
        const { result } = await spans([{ pattern: 'ERROR', background: RED }], ['ok ER', 'R', 'OR done'])
        expect(result).toEqual([{ row: 0, col: 3, width: 5, background: RED, foreground: undefined }])
    })

    it('matches text split by colour escape sequences, which stay untouched', async () => {
        const { result, term } = await spans(
            [{ pattern: 'error', foreground: BLUE }],
            ['\x1b[31mERR\x1b[0', 'mOR\x1b[1;3', '2m!\x1b[0m'],
        )
        expect(result).toEqual([{ row: 0, col: 0, width: 5, foreground: BLUE, background: undefined }])
        // The SGR colours written by the program are still in the cells
        const cell = term.buffer.active.getLine(0)!.getCell(0)!
        expect(cell.isFgPalette() && cell.getFgColor()).toBe(1)
    })

    it('doesn\'t match escape sequence bytes as text', async () => {
        const { result } = await spans([{ pattern: '31m', background: RED }], ['\x1b[31mhello\x1b[0m'])
        expect(result).toEqual([])
    })

    it('matches across a wrapped row', async () => {
        const { result } = await spans([{ pattern: 'NEEDLE', background: RED }], ['x'.repeat(17) + 'NEEDLE'], 20)
        expect(result).toEqual([
            { row: 0, col: 17, width: 3, background: RED, foreground: undefined },
            { row: 1, col: 0, width: 3, background: RED, foreground: undefined },
        ])
    })

    it('maps wide characters to their cells', async () => {
        const { result } = await spans([{ pattern: '错误', background: RED }], ['ab 错误 ERR'])
        expect(result).toEqual([{ row: 0, col: 3, width: 4, background: RED, foreground: undefined }])
    })

    it('gives overlapping cells to the rule higher in the list', async () => {
        const { h } = await spans([
            { pattern: 'WARN', foreground: RED },
            { pattern: 'WARNING', foreground: BLUE },
        ], ['WARNING'])
        // Registered last wins in xterm, so the first rule's decoration comes after the second's
        expect(h.debugSpans().map(s => s.foreground)).toEqual([BLUE, RED])
    })

    it('keeps the text that a selection copies unchanged', async () => {
        const { term } = await spans([{ pattern: 'secret', background: RED }], ['a secret b'])
        expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('a secret b')
    })

    it('rescans a line after it is overwritten', async () => {
        currentRules = [{ pattern: 'FAIL', background: RED }]
        const term = await terminal()
        const h = highlighter(term, currentRules)
        expect(await feed(term, h, 'progress FAIL')).toHaveLength(1)
        await write(term, '\r\x1b[2Kprogress ok')
        // The app learns which rows changed from xterm's render event, which needs a DOM renderer
        ;(h as any).markRows(0, 0)
        h.flush()
        expect(h.debugSpans()).toEqual([])
    })

    it('reads the logical line of a continuation row', async () => {
        const term = await terminal(10)
        await write(term, '0123456789abcdef\r\nnext')
        const line = readLogicalLine(term.buffer.active, 1)!
        expect(line.startRow).toBe(0)
        expect(line.text).toBe('0123456789abcdef')
    })

    it('resolves every row of a wrapped line to the same rows, so results never overlap', async () => {
        const term = new Terminal({ cols: 10, rows: 10, scrollback: 1000, allowProposedApi: true })
        await write(term, 'x'.repeat(10 * 5) + '\r\n' + 'y'.repeat(10 * (MAX_LOGICAL_ROWS + 5)) + '\r\nend')
        for (const row of [0, 2, 4]) {
            expect(readLogicalLine(term.buffer.active, row)).toMatchObject({ startRow: 0, endRow: 4 })
        }
        // Too long to match as a whole: each row on its own
        for (const row of [5, 6, 40, 5 + MAX_LOGICAL_ROWS + 4]) {
            expect(readLogicalLine(term.buffer.active, row)).toMatchObject({ startRow: row, endRow: row, text: 'y'.repeat(10) })
        }
    })

    it('waits for output scrolling a screen per frame to settle', async () => {
        vi.useFakeTimers()
        try {
            currentRules = [{ pattern: 'y', background: RED }]
            const term = await terminal(10, 5)
            const h = highlighter(term, currentRules)
            h.flush()
            const spew = write(term, 'y\r\n'.repeat(20) + 'y')
            await vi.runAllTimersAsync()
            await spew
            // As xterm's render event would
            ;(h as any).markRows(0, 4)
            h.flush()
            expect(h.debugSpans()).toEqual([])
            vi.advanceTimersByTime(SETTLE_MS)
            h.flush()
            expect(h.debugSpans()).toHaveLength(5)
        } finally {
            vi.useRealTimers()
        }
    })

    it('switches off a rule that is too slow', async () => {
        const onSlow = vi.fn()
        const term = await terminal(200)
        await write(term, 'a'.repeat(150))
        const h = new Highlighter(term, onSlow, () => null)
        const [rule] = compileRules([{ pattern: 'a', background: RED }])
        const exec = rule.regex.exec.bind(rule.regex)
        let now = 0
        vi.spyOn(performance, 'now').mockImplementation(() => now)
        rule.regex.exec = (s: string) => {
            now += 1
            return exec(s)
        }
        h.setRules([rule], true)
        h.flush()
        vi.restoreAllMocks()
        expect(onSlow).toHaveBeenCalledWith(rule)
        expect(h.debugSpans()).toEqual([])
    })
})
