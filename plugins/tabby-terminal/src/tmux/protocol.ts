/**
 * tmux control mode (`tmux -CC`) wire format: pure parsing and command building.
 * See docs/tmux-control-mode.md.
 */

/** `ESC P 1000 p`: printed by `tmux -CC` before the first control line */
export const TMUX_DCS_START = new Uint8Array([0x1b, 0x50, 0x31, 0x30, 0x30, 0x30, 0x70])
/** ST, printed after `%exit` */
export const TMUX_DCS_END = new Uint8Array([0x1b, 0x5c])

export type TmuxNotification =
    | { type: 'output', paneId: number, data: Uint8Array }
    | { type: 'window-add', windowId: number }
    | { type: 'window-close', windowId: number, unlinked: boolean }
    | { type: 'window-renamed', windowId: number, name: string }
    | { type: 'layout-change', windowId: number, layout: string }
    | { type: 'window-pane-changed', windowId: number, paneId: number }
    | { type: 'session-changed', sessionId: number, name: string }
    | { type: 'session-window-changed', sessionId: number, windowId: number }
    | { type: 'sessions-changed' }
    | { type: 'pause', paneId: number }
    | { type: 'continue', paneId: number }
    | { type: 'exit', reason: string|null }
    | { type: 'unknown', name: string, line: string }

export interface TmuxCommandResponse {
    number: number
    /** Bit 0 set: sent by this client. The initial command from tmux's command line has 0 */
    flags: number
    error: boolean
    lines: string[]
}

export type TmuxControlEvent =
    | { kind: 'notification', notification: TmuxNotification }
    | { kind: 'response', response: TmuxCommandResponse }

const textDecoder = new TextDecoder()

function decodeLine (bytes: Uint8Array): string {
    return textDecoder.decode(bytes)
}

function parseId (token: string|undefined, sigil: string): number|null {
    if (!token?.startsWith(sigil)) {
        return null
    }
    const n = Number(token.slice(1))
    return Number.isInteger(n) && n >= 0 ? n : null
}

/** Decodes `%output` data: octal escapes for bytes below 0x20 and `\`, everything else raw */
export function unescapeOutput (bytes: Uint8Array): Uint8Array {
    const out = new Uint8Array(bytes.length)
    let o = 0
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i]
        if (b === 0x5c && i + 3 < bytes.length &&isOctal(bytes[i + 1]) && isOctal(bytes[i + 2]) && isOctal(bytes[i + 3])) {
            out[o++] = ((bytes[i + 1] - 0x30) << 6 | (bytes[i + 2] - 0x30) << 3 | bytes[i + 3] - 0x30) & 0xff
            i += 3
        } else {
            out[o++] = b
        }
    }
    return out.subarray(0, o)
}

function isOctal (b: number|undefined): boolean {
    return b !== undefined && b >= 0x30 && b <= 0x37
}

function indexOfByte (bytes: Uint8Array, byte: number, from: number, count: number): number {
    let pos = from
    for (let n = 0; n < count; n++) {
        pos = bytes.indexOf(byte, pos)
        if (pos === -1) {
            return -1
        }
        pos++
    }
    return pos
}

/** Parses one control line outside a `%begin` block. Returns null for a non-notification line */
export function parseNotification (line: Uint8Array): TmuxNotification|null {
    if (line[0] !== 0x25) {
        return null
    }
    // %output's payload is bytes; the rest is text
    if (startsWith(line, '%output ')) {
        const dataStart = indexOfByte(line, 0x20, 0, 2)
        const paneId = parseId(decodeLine(line.subarray(8, dataStart === -1 ? line.length : dataStart - 1)), '%')
        if (paneId === null) {
            return null
        }
        return { type: 'output', paneId, data: dataStart === -1 ? new Uint8Array() : unescapeOutput(line.subarray(dataStart)) }
    }
    if (startsWith(line, '%extended-output ')) {
        // %extended-output %pane age ... : data
        const colon = indexOfSubsequence(line, [0x20, 0x3a, 0x20])
        const head = decodeLine(line.subarray(0, colon === -1 ? line.length : colon)).split(' ')
        const paneId = parseId(head[1], '%')
        if (paneId === null) {
            return null
        }
        return { type: 'output', paneId, data: colon === -1 ? new Uint8Array() : unescapeOutput(line.subarray(colon + 3)) }
    }

    const text = decodeLine(line)
    const space = text.indexOf(' ')
    const name = space === -1 ? text : text.slice(0, space)
    const rest = space === -1 ? '' : text.slice(space + 1)
    const args = rest.split(' ')
    const unknown: TmuxNotification = { type: 'unknown', name, line: text }

    switch (name) {
        case '%window-add': {
            const windowId = parseId(args[0], '@')
            return windowId === null ? unknown : { type: 'window-add', windowId }
        }
        case '%window-close':
        case '%unlinked-window-close': {
            const windowId = parseId(args[0], '@')
            return windowId === null ? unknown : { type: 'window-close', windowId, unlinked: name === '%unlinked-window-close' }
        }
        case '%window-renamed': {
            const windowId = parseId(args[0], '@')
            return windowId === null ? unknown : { type: 'window-renamed', windowId, name: afterFirst(rest) }
        }
        case '%layout-change': {
            const windowId = parseId(args[0], '@')
            return windowId === null || !args[1] ? unknown : { type: 'layout-change', windowId, layout: args[1] }
        }
        case '%window-pane-changed': {
            const windowId = parseId(args[0], '@')
            const paneId = parseId(args[1], '%')
            return windowId === null || paneId === null ? unknown : { type: 'window-pane-changed', windowId, paneId }
        }
        case '%session-changed': {
            const sessionId = parseId(args[0], '$')
            return sessionId === null ? unknown : { type: 'session-changed', sessionId, name: afterFirst(rest) }
        }
        case '%session-window-changed': {
            const sessionId = parseId(args[0], '$')
            const windowId = parseId(args[1], '@')
            return sessionId === null || windowId === null ? unknown : { type: 'session-window-changed', sessionId, windowId }
        }
        case '%sessions-changed':
            return { type: 'sessions-changed' }
        case '%pause':
        case '%continue': {
            const paneId = parseId(args[0], '%')
            return paneId === null ? unknown : { type: name === '%pause' ? 'pause' : 'continue', paneId }
        }
        case '%exit':
            return { type: 'exit', reason: rest || null }
    }
    return unknown
}

function afterFirst (s: string): string {
    const i = s.indexOf(' ')
    return i === -1 ? '' : s.slice(i + 1)
}

function startsWith (bytes: Uint8Array, prefix: string): boolean {
    if (bytes.length < prefix.length) {
        return false
    }
    for (let i = 0; i < prefix.length; i++) {
        if (bytes[i] !== prefix.charCodeAt(i)) {
            return false
        }
    }
    return true
}

function indexOfSubsequence (bytes: Uint8Array, seq: number[]): number {
    outer: for (let i = 0; i + seq.length <= bytes.length; i++) {
        for (let j = 0; j < seq.length; j++) {
            if (bytes[i + j] !== seq[j]) {
                continue outer
            }
        }
        return i
    }
    return -1
}

/** Splits control output into lines and assembles `%begin` blocks. Feed it the bytes after the DCS */
export class TmuxControlParser {
    private pending: Uint8Array[] = []
    private block: { number: number, flags: number, lines: string[] }|null = null
    /** After `%exit` nothing more is parsed: the rest is the ST and then plain terminal output */
    exited = false

    /** Returns the events in `data`; a partial last line is kept for the next call */
    feed (data: Uint8Array): TmuxControlEvent[] {
        const events: TmuxControlEvent[] = []
        if (this.exited) {
            this.pending.push(data.slice())
            return events
        }
        let start = 0
        for (;;) {
            const nl = data.indexOf(0x0a, start)
            if (nl === -1) {
                break
            }
            let line = data.subarray(start, nl)
            if (this.pending.length) {
                line = concat([...this.pending, line])
                this.pending = []
            }
            if (line.length && line[line.length - 1] === 0x0d) {
                line = line.subarray(0, line.length - 1)
            }
            this.handleLine(line, events)
            start = nl + 1
            if (this.exited) {
                break
            }
        }
        if (start < data.length) {
            this.pending.push(data.slice(start))
        }
        return events
    }

    /** Bytes of an unterminated line, e.g. the ST that follows `%exit` */
    takePending (): Uint8Array {
        const rest = concat(this.pending)
        this.pending = []
        return rest
    }

    private handleLine (line: Uint8Array, events: TmuxControlEvent[]) {
        if (this.block) {
            const guard = /^%(end|error) (\d+) (\d+) (\d+)$/.exec(startsWith(line, '%') ? decodeLine(line) : '')
            if (guard && Number(guard[3]) === this.block.number) {
                events.push({
                    kind: 'response',
                    response: { number: this.block.number, flags: this.block.flags, error: guard[1] === 'error', lines: this.block.lines },
                })
                this.block = null
            } else {
                this.block.lines.push(decodeLine(line))
            }
            return
        }
        if (startsWith(line, '%begin ')) {
            const m = /^%begin (\d+) (\d+) (\d+)$/.exec(decodeLine(line))
            if (m) {
                this.block = { number: Number(m[2]), flags: Number(m[3]), lines: [] }
                return
            }
        }
        const notification = parseNotification(line)
        if (notification) {
            events.push({ kind: 'notification', notification })
            this.exited = notification.type === 'exit'
        }
    }
}

function concat (chunks: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let o = 0
    for (const c of chunks) {
        out.set(c, o)
        o += c.length
    }
    return out
}

export interface TmuxLayoutPane {
    kind: 'pane'
    width: number
    height: number
    x: number
    y: number
    paneId: number
}

export interface TmuxLayoutSplit {
    kind: 'split'
    /** `h`: children side by side (`{}`), `v`: stacked (`[]`) */
    orientation: 'h' | 'v'
    width: number
    height: number
    x: number
    y: number
    children: TmuxLayoutNode[]
}

export type TmuxLayoutNode = TmuxLayoutPane | TmuxLayoutSplit

/** Parses a window layout such as `d67e,80x24,0,0{40x24,0,0,0,39x24,41,0[39x12,41,0,1,39x11,41,13,2]}` */
export function parseLayout (layout: string): TmuxLayoutNode {
    const m = /^[0-9a-f]{4},/.exec(layout)
    if (!m) {
        throw new Error(`Invalid tmux layout: ${layout}`)
    }
    let pos = m[0].length

    const number = (): number => {
        const start = pos
        while (pos < layout.length && layout[pos] >= '0' && layout[pos] <= '9') {
            pos++
        }
        if (pos === start) {
            throw new Error(`Invalid tmux layout at ${pos}: ${layout}`)
        }
        return Number(layout.slice(start, pos))
    }
    const expect = (c: string) => {
        if (layout[pos] !== c) {
            throw new Error(`Invalid tmux layout at ${pos}, expected "${c}": ${layout}`)
        }
        pos++
    }

    const cell = (): TmuxLayoutNode => {
        const width = number()
        expect('x')
        const height = number()
        expect(',')
        const x = number()
        expect(',')
        const y = number()
        const open = layout[pos]
        if (open === '{' || open === '[') {
            pos++
            const close = open === '{' ? '}' : ']'
            const children = [cell()]
            while (layout[pos] === ',') {
                pos++
                children.push(cell())
            }
            expect(close)
            return { kind: 'split', orientation: open === '{' ? 'h' : 'v', width, height, x, y, children }
        }
        expect(',')
        return { kind: 'pane', width, height, x, y, paneId: number() }
    }

    const root = cell()
    if (pos !== layout.length) {
        throw new Error(`Trailing data in tmux layout at ${pos}: ${layout}`)
    }
    return root
}

export function layoutPaneIds (node: TmuxLayoutNode): number[] {
    return node.kind === 'pane' ? [node.paneId] : node.children.flatMap(layoutPaneIds)
}

/** Quotes an argument for tmux's command parser */
export function quoteArgument (arg: string): string {
    return `'${arg.replace(/'/g, `'\\''`)}'`
}

const SEND_KEYS_CHUNK = 256

/** `send-keys -H` commands typing `data` into a pane, any bytes, no quoting involved */
export function buildSendKeys (paneId: number, data: Uint8Array): string[] {
    const commands: string[] = []
    for (let i = 0; i < data.length; i += SEND_KEYS_CHUNK) {
        const hex = Array.from(data.subarray(i, i + SEND_KEYS_CHUNK), b => b.toString(16).padStart(2, '0'))
        commands.push(`send-keys -t %${paneId} -H ${hex.join(' ')}`)
    }
    return commands
}
