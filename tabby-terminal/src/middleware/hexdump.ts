/**
 * Hex dump in the layout of the `hexer` npm package (which needs Node streams and `Buffer`):
 *
 * ```
 *     00: 48 65 6c 6c 6f  Hello
 * ```
 */
export interface HexdumpOptions {
    /** Bytes per row */
    cols?: number
    /** Bytes per group of hex digits */
    group?: number
    /** Minimum width of the offset column */
    gutter?: number
    /** Between offset and hex digits */
    headSep?: string
    /** Between groups */
    groupSeparator?: string
    /** Between hex digits and the printable column */
    divide?: string
    /** Padding for missing bytes in the last row */
    emptyHexen?: string
    emptyHuman?: string
}

function pad (c: string, s: string, width: number): string {
    while (s.length < width) {
        s = c + s
    }
    return s
}

function byteToChar (b: number): string {
    return b > 0x1f && b < 0x7f ? String.fromCharCode(b) : '.'
}

export function hexdump (data: Uint8Array, options: HexdumpOptions = {}): string {
    if (!data.length) {
        return ''
    }
    const cols = options.cols ?? 16
    const group = options.group ?? 2
    const headSep = options.headSep ?? ': '
    const groupSeparator = options.groupSeparator ?? ' '
    const divide = options.divide ?? '  '
    const emptyHexen = options.emptyHexen ?? '  '
    const emptyHuman = options.emptyHuman ?? ''
    const offsetWidth = 2 * Math.ceil(data.length.toString(16).length / 2)
    const gutter = Math.max(offsetWidth, options.gutter ?? 0)

    const lines: string[] = []
    for (let row = 0; row < data.length; row += cols) {
        let hexen = ''
        let human = ''
        for (let col = 0; col < cols; col++) {
            if (col !== 0 && col % group === 0) {
                hexen += groupSeparator
            }
            if (row + col < data.length) {
                const b = data[row + col]
                hexen += pad('0', b.toString(16), 2)
                human += byteToChar(b)
            } else {
                hexen += emptyHexen
                human += emptyHuman
            }
        }
        const head = pad(' ', pad('0', row.toString(16), offsetWidth), gutter)
        lines.push(head + headSep + hexen + divide + human)
    }
    return lines.join('\n')
}
