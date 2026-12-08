import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hexdump } from '../src/middleware/hexdump.ts'
import { LineEditor } from '../src/middleware/lineEditor.ts'
import { TerminalStreamProcessor } from '../src/middleware/streamProcessing.ts'

const GRAY_DIVIDE = '\u001b[90m ｜ \u001b[39m'
const GRAY_EMPTY = '\u001b[90m╳\u001b[39m'
const OPTIONS = { group: 1, gutter: 4, divide: GRAY_DIVIDE, emptyHuman: GRAY_EMPTY }

const bytes = (text: string) => new TextEncoder().encode(text)
const text = (chunks: Uint8Array[]) => new TextDecoder().decode(Buffer.concat(chunks))

describe('hexdump', () => {
    // Golden lines produced by the `hexer` package this replaces
    it('matches hexer for a short row', () => {
        assert.equal(
            hexdump(bytes('Hello'), OPTIONS),
            '  00: 48 65 6c 6c 6f' + '   '.repeat(11) + GRAY_DIVIDE + 'Hello' + GRAY_EMPTY.repeat(11),
        )
    })

    it('matches hexer for a full row', () => {
        assert.equal(
            hexdump(Uint8Array.from({ length: 16 }, (_, i) => i * 13 & 0xff), OPTIONS),
            "  00: 00 0d 1a 27 34 41 4e 5b 68 75 82 8f 9c a9 b6 c3\u001b[90m ｜ \u001b[39m...'4AN[hu......",
        )
    })

    it('matches hexer defaults', () => {
        assert.equal(hexdump(bytes('abc')), '00: 6162 63                                  abc')
        assert.equal(hexdump(new Uint8Array(0), OPTIONS), '')
    })

    it('dumps every row with growing offsets', () => {
        const lines = hexdump(Uint8Array.from({ length: 300 }, (_, i) => i & 0xff), OPTIONS).split('\n')
        assert.equal(lines.length, 19)
        assert.ok(lines[0].startsWith('0000: 00 01 02'))
        assert.ok(lines[1].startsWith('0010: 10 11 12'))
        assert.ok(lines[18].startsWith('0120: 20 21 22'))
        assert.ok(lines[18].endsWith(GRAY_EMPTY.repeat(4)))
    })
})

function editor () {
    const output: string[] = []
    const lines: string[] = []
    const e = new LineEditor('> ', t => output.push(t), l => lines.push(l))
    return { e, output, lines, feed: (s: string) => e.feed(bytes(s)) }
}

describe('LineEditor', () => {
    it('inserts, edits and submits', () => {
        const { e, lines, feed } = editor()
        feed('helo')
        feed('\x1b[D')
        feed('l')
        assert.equal(e.line, 'hello')
        assert.equal(e.cursor, 4)
        feed('\x1b[F world\r')
        assert.deepEqual(lines, ['hello world'])
        assert.equal(e.line, '')
    })

    it('handles backspace, delete, home and kill commands', () => {
        const { e, lines, feed } = editor()
        feed('abcdef\x7f\x7f')
        assert.equal(e.line, 'abcd')
        feed('\x1b[H\x1b[3~')
        assert.equal(e.line, 'bcd')
        assert.equal(e.cursor, 0)
        feed('\x05 foo bar\x17')
        assert.equal(e.line, 'bcd foo ')
        feed('\x01\x1b[C\x0b')
        assert.equal(e.line, 'b')
        feed('xyz\x15')
        assert.equal(e.line, '')
        feed('q\r\n')
        assert.deepEqual(lines, ['q'])
    })

    it('browses history and restores the edited line', () => {
        const { e, lines, feed } = editor()
        feed('one\rtwo\r')
        feed('dra')
        feed('\x1b[A')
        assert.equal(e.line, 'two')
        feed('\x1b[A\x1b[A')
        assert.equal(e.line, 'one')
        feed('\x1b[B\x1b[B')
        assert.equal(e.line, 'dra')
        feed('\x1b[A\r')
        assert.deepEqual(lines, ['one', 'two', 'two'])
    })

    it('discards the line on Ctrl-C', () => {
        const { e, output, lines, feed } = editor()
        feed('rm -rf\x03')
        assert.equal(e.line, '')
        assert.ok(output.join('').includes('^C\r\n'))
        assert.deepEqual(lines, [])
    })

    it('waits for split escape sequences and UTF-8 characters', () => {
        const { e, feed } = editor()
        feed('ab\x1b')
        feed('[')
        feed('D')
        assert.equal(e.cursor, 1)
        const euro = bytes('€')
        e.feed(euro.subarray(0, 1))
        e.feed(euro.subarray(1))
        assert.equal(e.line, 'a€b')
    })

    it('redraws the prompt with the cursor in place', () => {
        const { e, output, feed } = editor()
        feed('abc\x1b[D\x1b[D')
        output.length = 0
        e.prompt()
        assert.equal(output.join(''), '\r\x1b[2K> abc\x1b[2D')
    })
})

describe('TerminalStreamProcessor', () => {
    function setup (options: any) {
        const p = new TerminalStreamProcessor({ inputMode: null, inputNewlines: null, outputMode: null, outputNewlines: null, ...options })
        const terminal: Uint8Array[] = []
        const session: Uint8Array[] = []
        p.outputToTerminal$.subscribe(x => terminal.push(x))
        p.outputToSession$.subscribe(x => session.push(x))
        p.start()
        return { p, terminal, session }
    }

    it('converts newlines', () => {
        const { p, session, terminal } = setup({ inputNewlines: 'crlf', outputNewlines: 'lf' })
        p.feedFromTerminal(bytes('a\rb\nc\r\n'))
        p.feedFromSession(bytes('x\r\ny\rz'))
        assert.equal(text(session), 'a\r\nb\r\nc\r\n')
        assert.equal(text(terminal), 'x\ny\nz')
        p.close()
    })

    it('sends readline-hex lines as bytes', () => {
        const { p, session } = setup({ inputMode: 'readline-hex' })
        p.feedFromTerminal(bytes('0x41 42 0a\r'))
        assert.deepEqual([...Buffer.concat(session)], [0x41, 0x42, 0x0a])
        p.close()
    })

    it('sends readline lines with a newline and echoes input', () => {
        const { p, session, terminal } = setup({ inputMode: 'readline' })
        p.feedFromTerminal(bytes('ls\r'))
        assert.equal(text(session), 'ls\n')
        assert.ok(text(terminal).includes('> ls'))
        p.close()
    })

    it('dumps output as hex', () => {
        const { p, terminal } = setup({ outputMode: 'hex' })
        p.feedFromSession(bytes('Hi'))
        assert.ok(text(terminal).startsWith('\r\n  00: 48 69'))
        p.close()
    })
})
