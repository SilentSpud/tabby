/**
 * A minimal readline-style line editor for the `readline` input modes of
 * {@link TerminalStreamProcessor}, replacing Node's `readline` module.
 *
 * Supports: insertion at the cursor, Backspace, Delete, Left/Right, Home/End (also Ctrl-A/Ctrl-E),
 * Up/Down history, Ctrl-U (kill to start), Ctrl-K (kill to end), Ctrl-W (kill word back),
 * Ctrl-C (discard the line) and Enter. The line is redrawn with ANSI sequences.
 */
export class LineEditor {
    line = ''
    cursor = 0
    /** Set while a password is typed: keeps it out of the history */
    hidden = false

    private history: string[] = []
    /** Index into history while browsing it, -1 when editing a fresh line */
    private historyIndex = -1
    private savedLine = ''
    private decoder = new TextDecoder()
    /** Incomplete escape sequence left over from the previous chunk */
    private pendingEscape = ''
    private lastWasCR = false

    constructor (
        private promptText: string,
        private write: (text: string) => void,
        private onLine: (line: string) => void,
        private historySize = 30,
    ) { }

    /** Feeds raw terminal input */
    feed (data: Uint8Array): void {
        let text = this.pendingEscape + this.decoder.decode(data, { stream: true })
        this.pendingEscape = ''
        while (text.length) {
            const consumed = this.handle(text)
            if (consumed === 0) {
                // Incomplete escape sequence - wait for more input
                this.pendingEscape = text
                return
            }
            text = text.substring(consumed)
        }
    }

    /** Writes the prompt and the current line. Like readline's `prompt(true)`, keeps the cursor position */
    prompt (): void {
        this.refresh()
    }

    /** Returns the unfinished line and starts afresh, without redrawing */
    takeLine (): string {
        const line = this.line
        this.line = ''
        this.cursor = 0
        this.historyIndex = -1
        this.savedLine = ''
        this.pendingEscape = ''
        return line
    }

    /** Redraws prompt and line, e.g. after a resize */
    refresh (): void {
        let out = '\r\x1b[2K' + this.promptText + this.line
        const back = this.line.length - this.cursor
        if (back > 0) {
            out += `\x1b[${back}D`
        }
        this.write(out)
    }

    /** Handles the input at the start of `text`, returns the number of characters consumed (0: incomplete) */
    private handle (text: string): number {
        const c = text[0]
        const wasCR = this.lastWasCR
        this.lastWasCR = false

        if (c === '\x1b') {
            return this.handleEscape(text)
        }
        if (c === '\r') {
            this.lastWasCR = true
            this.submit()
        } else if (c === '\n') {
            if (!wasCR) {
                this.submit()
            }
        } else if (c === '\x7f' || c === '\x08') {
            this.backspace()
        } else if (c === '\x01') {
            this.moveTo(0)
        } else if (c === '\x05') {
            this.moveTo(this.line.length)
        } else if (c === '\x02') {
            this.moveTo(this.cursor - 1)
        } else if (c === '\x06') {
            this.moveTo(this.cursor + 1)
        } else if (c === '\x15') {
            this.setLine(this.line.substring(this.cursor), 0)
        } else if (c === '\x0b') {
            this.setLine(this.line.substring(0, this.cursor), this.cursor)
        } else if (c === '\x17') {
            const before = this.line.substring(0, this.cursor).replace(/\S+\s*$|\s+$/, '')
            this.setLine(before + this.line.substring(this.cursor), before.length)
        } else if (c === '\x03') {
            this.write('^C\r\n')
            this.line = ''
            this.cursor = 0
            this.historyIndex = -1
            this.refresh()
        } else if (c >= ' ' || c === '\t') {
            // Insert the whole run of printable characters at once
            let end = 1
            while (end < text.length && (text[end] >= ' ' && text[end] !== '\x7f' || text[end] === '\t')) {
                end++
            }
            const insert = text.substring(0, end)
            this.setLine(this.line.substring(0, this.cursor) + insert + this.line.substring(this.cursor), this.cursor + insert.length)
            return end
        }
        // Other control characters are ignored
        return 1
    }

    private handleEscape (text: string): number {
        if (text.length < 2) {
            return 0
        }
        if (text[1] !== '[' && text[1] !== 'O') {
            // Alt+key - ignored
            return 2
        }
        // CSI / SS3: parameters, then a final byte in 0x40-0x7e
        let end = 2
        while (end < text.length && /[0-9;]/.test(text[end])) {
            end++
        }
        if (end >= text.length) {
            return 0
        }
        const params = text.substring(2, end)
        const final = text[end]
        switch (final) {
            case 'A': this.historyUp(); break
            case 'B': this.historyDown(); break
            case 'C': this.moveTo(this.cursor + 1); break
            case 'D': this.moveTo(this.cursor - 1); break
            case 'H': this.moveTo(0); break
            case 'F': this.moveTo(this.line.length); break
            case '~':
                if (params === '1' || params === '7') {
                    this.moveTo(0)
                } else if (params === '4' || params === '8') {
                    this.moveTo(this.line.length)
                } else if (params === '3') {
                    this.deleteForward()
                }
                break
        }
        return end + 1
    }

    private submit () {
        const line = this.line
        // Like readline: move to the end and start a new terminal line
        this.write('\r\n')
        if (line && !this.hidden && this.history[0] !== line) {
            this.history.unshift(line)
            this.history.splice(this.historySize)
        }
        this.historyIndex = -1
        this.line = ''
        this.cursor = 0
        this.onLine(line)
    }

    private backspace () {
        if (this.cursor > 0) {
            this.setLine(this.line.substring(0, this.cursor - 1) + this.line.substring(this.cursor), this.cursor - 1)
        }
    }

    private deleteForward () {
        if (this.cursor < this.line.length) {
            this.setLine(this.line.substring(0, this.cursor) + this.line.substring(this.cursor + 1), this.cursor)
        }
    }

    private historyUp () {
        if (this.hidden || this.historyIndex + 1 >= this.history.length) {
            return
        }
        if (this.historyIndex === -1) {
            this.savedLine = this.line
        }
        this.historyIndex++
        const entry = this.history[this.historyIndex]
        this.setLine(entry, entry.length)
    }

    private historyDown () {
        if (this.hidden || this.historyIndex === -1) {
            return
        }
        this.historyIndex--
        const entry = this.historyIndex === -1 ? this.savedLine : this.history[this.historyIndex]
        this.setLine(entry, entry.length)
    }

    private moveTo (position: number) {
        position = Math.max(0, Math.min(this.line.length, position))
        if (position === this.cursor) {
            return
        }
        const delta = position - this.cursor
        this.cursor = position
        this.write(delta > 0 ? `\x1b[${delta}C` : `\x1b[${-delta}D`)
    }

    private setLine (line: string, cursor: number) {
        this.line = line
        this.cursor = cursor
        this.refresh()
    }
}
