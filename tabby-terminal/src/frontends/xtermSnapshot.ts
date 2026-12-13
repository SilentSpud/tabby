import type { Terminal } from '@xterm/xterm'
import type { SerializeAddon } from '@xterm/addon-serialize'

/**
 * A terminal's normal buffer and the parser state that SerializeAddon leaves out, so that a hidden
 * tab can dispose its xterm and later resume exactly where it was. The extra state is read from
 * xterm's internals (all public fields in its source); xtermSnapshot.test.ts checks that a restored
 * terminal matches one that never stopped, so an xterm upgrade that breaks this fails there.
 */
export interface XtermSnapshot {
    cols: number
    rows: number
    /** All lines, cursor position last */
    content: string
    /** Bytes held, for the memory budget */
    size: number
    state: ParserState
}

interface ExtendedCell { row: number, col: number, fg: number, bg: number, ext: any }

interface ParserState {
    x: number
    y: number
    ybase: number
    lines: number
    scrollTop: number
    scrollBottom: number
    tabs: Record<number, boolean|undefined>
    savedX: number
    savedY: number
    savedCurAttrData: any
    savedCharset: any
    curAttrData: any
    glevel: number
    charsets: any[]
    cursorHidden: boolean
    cursorInitialized: boolean
    modes: any
    decPrivateModes: any
    mouseProtocol: string
    mouseEncoding: string
    /** Cells with underline styles/colors or OSC 8 links, which SerializeAddon drops */
    extended: ExtendedCell[]
    links: Map<number, { id?: string, uri: string }>
}

const PARSER_GROUND = 0

/**
 * SerializeAddon builds its result with `+=`, a V8 rope of one node per cell run: ~25x the size of
 * the text (29 MB for 2.4 MB of it). Reading a character flattens it in place.
 */
export function flattenString (value: string): string {
    // Stored, so that an optimizing compiler can't drop the read
    flattenSink.last = value.charCodeAt(0)
    return value
}
const flattenSink = { last: 0 }

function core (xterm: Terminal): any {
    return (xterm as any)._core
}

/**
 * Whether `xterm` can be snapshotted now: on the normal buffer (full-screen apps keep state that
 * doesn't round-trip) and not inside an escape sequence or a surrogate pair.
 */
export function canSnapshot (xterm: Terminal): boolean {
    const c = core(xterm)
    const handler = c._inputHandler
    return xterm.buffer.active.type === 'normal'
        && handler._parser.currentState === PARSER_GROUND
        && !handler._parseStack.paused
        && !handler._stringDecoder._interim
}

export function captureSnapshot (xterm: Terminal, serializer: SerializeAddon): XtermSnapshot {
    const c = core(xterm)
    const buffer = c.buffer
    const handler = c._inputHandler
    const charsets = c._charsetService
    const content = flattenString(serializer.serialize({ excludeAltBuffer: true, excludeModes: true }))

    const extended: ExtendedCell[] = []
    const links = new Map<number, { id?: string, uri: string }>()
    const noteLink = (urlId: number) => {
        if (urlId && !links.has(urlId)) {
            const data = c._oscLinkService.getLinkData(urlId)
            if (data) {
                links.set(urlId, { id: data.id, uri: data.uri })
            }
        }
    }
    const cell = buffer.getNullCell()
    for (let row = 0; row < buffer.lines.length; row++) {
        const line = buffer.lines.get(row)
        // Sparse: most lines have none
        for (const key of Object.keys(line?._extendedAttrs ?? {})) {
            const col = Number(key)
            line.loadCell(col, cell)
            if (cell.hasExtendedAttrs()) {
                extended.push({ row, col, fg: cell.fg, bg: cell.bg, ext: cell.extended.clone() })
                noteLink(cell.extended.urlId)
            }
        }
    }
    noteLink(handler._curAttrData.extended.urlId)
    noteLink(buffer.savedCurAttrData.extended.urlId)

    return {
        cols: xterm.cols,
        rows: xterm.rows,
        content,
        size: content.length * 2 + extended.length * 64,
        state: {
            x: buffer.x,
            y: buffer.y,
            ybase: buffer.ybase,
            lines: buffer.lines.length,
            scrollTop: buffer.scrollTop,
            scrollBottom: buffer.scrollBottom,
            tabs: { ...buffer.tabs },
            savedX: buffer.savedX,
            savedY: buffer.savedY,
            savedCurAttrData: buffer.savedCurAttrData.clone(),
            savedCharset: buffer.savedCharset,
            curAttrData: handler._curAttrData.clone(),
            glevel: charsets.glevel,
            charsets: [...charsets._charsets],
            cursorHidden: c.coreService.isCursorHidden,
            cursorInitialized: c.coreService.isCursorInitialized,
            modes: { ...c.coreService.modes },
            decPrivateModes: { ...c.coreService.decPrivateModes },
            mouseProtocol: c.coreMouseService.activeProtocol,
            mouseEncoding: c.coreMouseService.activeEncoding,
            extended,
            links,
        },
    }
}

/** Replays `snapshot` into `xterm`, a fresh terminal of the same size; write nothing else until it resolves */
export async function restoreSnapshot (xterm: Terminal, snapshot: XtermSnapshot): Promise<void> {
    const written = (data: string) => new Promise<void>(resolve => xterm.write(data, resolve))
    await written(snapshot.content)
    // Serialization omits blank lines below the last content and can't move the cursor into them
    // without scrolling; scroll here so line indices match (the region is still the full screen)
    const buffer = core(xterm).buffer
    const missing = snapshot.state.lines - buffer.lines.length
    if (missing > 0) {
        buffer.y = xterm.rows - 1
        buffer.x = 0
        await written('\n'.repeat(missing))
    }
    applyState(xterm, snapshot.state)
}

function applyState (xterm: Terminal, s: ParserState): void {
    const c = core(xterm)
    const buffer = c.buffer
    const handler = c._inputHandler
    const charsets = c._charsetService
    const linkIds = new Map<number, number>()
    const linkFor = (urlId: number, row?: number): number => {
        if (!urlId) {
            return 0
        }
        const data = s.links.get(urlId)
        if (!data) {
            return 0
        }
        let id = linkIds.get(urlId)
        if (id === undefined) {
            id = c._oscLinkService.registerLink(data) as number
            linkIds.set(urlId, id)
        }
        if (row !== undefined) {
            c._oscLinkService.addLineToLink(id, row)
        }
        return id
    }
    const withLink = (attr: any) => {
        const copy = attr.clone()
        copy.extended.urlId = linkFor(attr.extended.urlId)
        copy.updateExtended()
        return copy
    }

    const cell = buffer.getNullCell()
    for (const { row, col, fg, bg, ext } of s.extended) {
        const line = buffer.lines.get(row)
        if (!line) {
            continue
        }
        line.loadCell(col, cell)
        // SerializeAddon writes links as plain underlines
        cell.fg = fg
        cell.bg = bg
        cell.extended = ext.clone()
        cell.extended.urlId = linkFor(ext.urlId, row)
        cell.updateExtended()
        line.setCell(col, cell)
    }

    buffer.ybase = s.ybase
    buffer.ydisp = s.ybase
    buffer.x = s.x
    buffer.y = s.y
    buffer.scrollTop = s.scrollTop
    buffer.scrollBottom = s.scrollBottom
    buffer.tabs = { ...s.tabs }
    buffer.savedX = s.savedX
    buffer.savedY = s.savedY
    buffer.savedCurAttrData = withLink(s.savedCurAttrData)
    buffer.savedCharset = s.savedCharset
    handler._curAttrData = withLink(s.curAttrData)
    charsets._charsets = [...s.charsets]
    charsets.setgLevel(s.glevel)
    c.coreService.isCursorHidden = s.cursorHidden
    c.coreService.isCursorInitialized = s.cursorInitialized
    c.coreService.modes = { ...s.modes }
    c.coreService.decPrivateModes = { ...s.decPrivateModes }
    c.coreMouseService.activeProtocol = s.mouseProtocol
    c.coreMouseService.activeEncoding = s.mouseEncoding
}
