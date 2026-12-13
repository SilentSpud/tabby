/**
 * A terminal restored from a snapshot must match one that never stopped: same cells, cursor,
 * modes and parser state, and the same result for whatever is written next.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { SerializeAddon } from '@xterm/addon-serialize'
import { canSnapshot, captureSnapshot, restoreSnapshot } from './xtermSnapshot'

const COLS = 40
const ROWS = 10
const terminals: Terminal[] = []

afterEach(() => {
    terminals.splice(0).forEach(t => t.dispose())
})

function terminal (): { xterm: Terminal, serializer: SerializeAddon } {
    const xterm = new Terminal({ cols: COLS, rows: ROWS, scrollback: 1000, allowProposedApi: true })
    const serializer = new SerializeAddon()
    xterm.loadAddon(serializer)
    terminals.push(xterm)
    return { xterm, serializer }
}

const write = (xterm: Terminal, data: string) => new Promise<void>(resolve => xterm.write(data, resolve))

/** Everything observable about the terminal, internals included */
function describeTerminal (xterm: Terminal): any {
    const core = (xterm as any)._core
    const buffer = core.buffer
    const links = core._oscLinkService
    const lines: any[] = []
    const cell = buffer.getNullCell()
    for (let row = 0; row < buffer.lines.length; row++) {
        const line = buffer.lines.get(row)
        const cells: any[] = []
        for (let col = 0; col < xterm.cols; col++) {
            line.loadCell(col, cell)
            cells.push([
                cell.getChars(), cell.getWidth(), cell.fg, cell.bg & ~0x10000000,
                cell.hasExtendedAttrs() ? [cell.extended.underlineStyle, cell.extended.underlineColor, links.getLinkData(cell.extended.urlId)] : null,
            ])
        }
        lines.push({ wrapped: line.isWrapped, cells })
    }
    const handler = core._inputHandler
    const attr = (a: any) => [a.fg, a.bg, a.extended.underlineStyle, a.extended.underlineColor, links.getLinkData(a.extended.urlId)]
    return {
        lines,
        x: buffer.x,
        y: buffer.y,
        ybase: buffer.ybase,
        scrollTop: buffer.scrollTop,
        scrollBottom: buffer.scrollBottom,
        tabs: Object.keys(buffer.tabs).filter(k => buffer.tabs[k]),
        saved: [buffer.savedX, buffer.savedY, attr(buffer.savedCurAttrData), buffer.savedCharset],
        pen: attr(handler._curAttrData),
        charset: [core._charsetService.glevel, core._charsetService.charset],
        cursorHidden: core.coreService.isCursorHidden,
        modes: { ...xterm.modes },
        dec: { ...core.coreService.decPrivateModes },
        mouseEncoding: core.coreMouseService.activeEncoding,
    }
}

/** Writes `before`, then compares a snapshot round trip against the original for `after` */
async function roundTrip (before: string, after: string): Promise<void> {
    const original = terminal()
    await write(original.xterm, before)
    expect(canSnapshot(original.xterm)).toBe(true)
    const snapshot = captureSnapshot(original.xterm, original.serializer)

    const restored = terminal()
    await restoreSnapshot(restored.xterm, snapshot)
    expect(describeTerminal(restored.xterm)).toEqual(describeTerminal(original.xterm))

    await write(original.xterm, after)
    await write(restored.xterm, after)
    expect(describeTerminal(restored.xterm)).toEqual(describeTerminal(original.xterm))
}

const ESC = '\x1b'
const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${ESC}[3${i % 8}m${prefix} ${i}${ESC}[0m`).join('\r\n')

describe('xterm snapshots', () => {
    it('restore scrollback, colors and the cursor', async () => {
        await roundTrip(lines(40) + '\r\n$ ', 'echo hi\r\nhi\r\n$ ')
    })

    it('restore a cleared screen with the cursor at the top', async () => {
        await roundTrip(lines(30) + `\r\n${ESC}[H${ESC}[2J$ `, 'ls\r\n' + lines(3, 'file'))
    })

    it('restore a cursor waiting to wrap and wrapped lines', async () => {
        await roundTrip('x'.repeat(COLS * 2 + 5) + '\r\n' + 'y'.repeat(COLS), 'z\r\n')
    })

    it('restore the pen, saved cursor, region, origin, charsets and modes', async () => {
        const before = lines(15)
            + `${ESC}[3;8r`             // scroll region
            + `${ESC}[5;7H${ESC}7`     // saved cursor
            + `${ESC}[?6h`             // origin mode
            + `${ESC}[2;3H`
            + `${ESC})0\x0e`           // G1 = DEC graphics, shifted in
            + `${ESC}[?25l${ESC}[?2004h${ESC}[?1000h${ESC}[?1006h${ESC}[?1h${ESC}=${ESC}[4h${ESC}[?1004h`
            + `${ESC}[5 q`             // blinking bar
            + `${ESC}[3g${ESC}[1;5H${ESC}H${ESC}[1;3H`   // a single tab stop at column 5
            + `${ESC}[1;38;2;10;20;30;48;5;200m`        // pen with no text yet
        const after = 'qqq\x0fabc\ttab\r\n\n\n\n\n\n\nscrolled in region'
            + `${ESC}8restored${ESC}[?6l${ESC}[r${ESC}[Hhome`
        await roundTrip(before, after)
    })

    it('restore underline styles, underline colors and OSC 8 links', async () => {
        const link = (uri: string, text: string, id = '') => `${ESC}]8;${id ? `id=${id}` : ''};${uri}\x07${text}${ESC}]8;;\x07`
        const before = lines(12)
            + `\r\n${ESC}[4:3;58;2;255;0;0mcurly red${ESC}[0m `
            + link('https://example.com/a', 'a link') + ' '
            + link('https://example.com/b', 'b'.repeat(COLS), 'b')
            + `\r\n${ESC}]8;;https://example.com/open\x07open link pen`
        await roundTrip(before, ` continues${ESC}]8;;\x07 plain`)
    })

    it('restore wide and combining characters', async () => {
        await roundTrip('日本語テキスト 😀 é ä\r\n' + 'あ'.repeat(COLS / 2 + 3), '終わり\r\n')
    })

    it('are refused in the alternate screen and inside an escape sequence', async () => {
        const { xterm } = terminal()
        await write(xterm, `${ESC}[?1049h`)
        expect(canSnapshot(xterm)).toBe(false)
        await write(xterm, `${ESC}[?1049l${ESC}[3`)
        expect(canSnapshot(xterm)).toBe(false)
        await write(xterm, '1m')
        expect(canSnapshot(xterm)).toBe(true)
    })
})
