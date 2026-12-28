/** Longer lines aren't a prompt */
export const MAX_PROMPT_LENGTH = 1024

const ALT_SCREEN_MODES = new Set(['1049', '1047', '47'])

/** Whether `data` switches to (true) or from (false) the alternate screen; null if it does neither */
export function altScreenSwitch (data: Uint8Array): boolean|null {
    let result: boolean|null = null
    for (let i = data.indexOf(0x1b); i >= 0 && i + 3 < data.length; i = data.indexOf(0x1b, i + 1)) {
        if (data[i + 1] !== 0x5b || data[i + 2] !== 0x3f) { // ESC [ ?
            continue
        }
        let j = i + 3
        let mode = ''
        while (j < data.length && j < i + 12 && (data[j] >= 0x30 && data[j] <= 0x39 || data[j] === 0x3b)) {
            mode += String.fromCharCode(data[j++])
        }
        if ((data[j] === 0x68 || data[j] === 0x6c) && mode.split(';').some(x => ALT_SCREEN_MODES.has(x))) {
            result = data[j] === 0x68 // h
        }
    }
    return result
}

/** Where the text after the last cursor move to another line starts in `data` (CSI A B E F H f d J), or 0 */
function afterLastLineMove (data: Uint8Array): number {
    for (let i = data.lastIndexOf(0x1b); i >= 0; i = i > 0 ? data.lastIndexOf(0x1b, i - 1) : -1) {
        if (data[i + 1] !== 0x5b) { // ESC [
            continue
        }
        let j = i + 2
        while (j < data.length && j < i + 16 && (data[j] >= 0x30 && data[j] <= 0x39 || data[j] === 0x3b)) {
            j++
        }
        if (j < data.length && 'ABEFHfdJ'.includes(String.fromCharCode(data[j]))) {
            return j + 1
        }
    }
    return 0
}

// CSI, OSC/DCS/APC strings, two-byte escapes, then the remaining C0 controls
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -~]?|[\x00-\x08\x0b-\x1f\x7f]/g

/**
 * The text of the line the cursor is on, as far as the output stream tells: what follows the last
 * CR or LF, without escape sequences. A prompt's text that scrolled past (a `cat` of a file) is
 * never the current line.
 */
export class CursorLine {
    private decoder = new TextDecoder()
    private raw = ''
    private overlong = false
    altScreen = false

    /**
     * `matchAltScreen`: whether the alternate screen has a cursor line too. Full-screen programs
     * (tmux, screen) place the cursor rather than break lines, so a move to another line starts one.
     */
    constructor (private matchAltScreen: () => boolean = () => false) { }

    /** Takes the next chunk of session output. */
    push (data: Uint8Array): void {
        this.altScreen = altScreenSwitch(data) ?? this.altScreen
        // CR, LF and ESC never occur inside a UTF-8 sequence
        const start = Math.max(
            Math.max(data.lastIndexOf(10), data.lastIndexOf(13)) + 1,
            this.altScreen && this.matchAltScreen() ? afterLastLineMove(data) : 0,
        )
        if (start > 0) {
            this.decoder.decode()
            this.raw = ''
            this.overlong = false
            data = data.subarray(start)
        }
        if (this.overlong || data.length > 4 * MAX_PROMPT_LENGTH) {
            this.raw = ''
            this.overlong = true
            return
        }
        this.raw += this.decoder.decode(data, { stream: true })
        if (this.raw.length > 4 * MAX_PROMPT_LENGTH) {
            this.raw = ''
            this.overlong = true
        }
    }

    /** null in the alternate screen (a full-screen program) unless matched there, and on overlong lines */
    text (): string|null {
        if (this.altScreen && !this.matchAltScreen() || this.overlong) {
            return null
        }
        const text = this.raw.replace(ESCAPES, '')
        return text.length > MAX_PROMPT_LENGTH ? null : text
    }

    /** Forgets the current line. */
    reset (): void {
        this.decoder = new TextDecoder()
        this.raw = ''
        this.overlong = false
    }
}

/**
 * Matches a prompt on the cursor line, outside the alternate screen unless `matchAltScreen` says
 * so. Fires once per prompt: again only after a line break or `reset()` (call it on input), not
 * when a full-screen program moves the cursor away and back.
 */
export class PromptLineMatcher<T> {
    private line: CursorLine
    private matched = false

    /** `match` returns null for text that isn't a prompt */
    constructor (private match: (text: string) => T|null, matchAltScreen?: () => boolean) {
        this.line = new CursorLine(matchAltScreen)
    }

    /** Whether the output seen so far left the terminal in the alternate screen. */
    get altScreen (): boolean {
        return this.line.altScreen
    }

    /** Takes the next chunk of output; returns the match if this chunk completed a new prompt, else null. */
    push (data: Uint8Array): T|null {
        if (data.includes(10) || data.includes(13)) {
            this.matched = false
        }
        this.line.push(data)
        const text = this.matched ? null : this.line.text()
        const result = text ? this.match(text) : null
        if (result !== null) {
            this.matched = true
        }
        return result
    }

    /** Forgets the current line and allows a match again. */
    reset (): void {
        this.line.reset()
        this.matched = false
    }
}
