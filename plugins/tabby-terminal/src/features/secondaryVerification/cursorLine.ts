import { MAX_PROMPT_LENGTH } from './rules'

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

// CSI, OSC/DCS/APC strings, two-byte escapes, then the remaining C0 controls
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -~]?|[\x00-\x08\x0b-\x1f\x7f]/g

/**
 * The text of the line the cursor is on, as far as the output stream tells: what follows the last
 * CR or LF, without escape sequences. Mirrors tabby-auto-sudo-password's prompt matcher, so a
 * prompt's text that scrolled past (a `cat` of a file) is never the current line.
 */
export class CursorLine {
    private decoder = new TextDecoder()
    private raw = ''
    private overlong = false
    altScreen = false

    push (data: Uint8Array): void {
        this.altScreen = altScreenSwitch(data) ?? this.altScreen
        // CR and LF never occur inside a UTF-8 sequence
        const lineBreak = Math.max(data.lastIndexOf(10), data.lastIndexOf(13))
        if (lineBreak >= 0) {
            this.decoder.decode()
            this.raw = ''
            this.overlong = false
            data = data.subarray(lineBreak + 1)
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

    /** null in the alternate screen (a full-screen program) and on overlong lines */
    text (): string|null {
        if (this.altScreen || this.overlong) {
            return null
        }
        const text = this.raw.replace(ESCAPES, '')
        return text.length > MAX_PROMPT_LENGTH ? null : text
    }

    reset (): void {
        this.decoder = new TextDecoder()
        this.raw = ''
        this.overlong = false
    }
}
