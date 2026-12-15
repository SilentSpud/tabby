const enum State { Ground, Escape, Csi, Osc, OscEscape, String, StringEscape }

/** DEC private modes an unloaded terminal still has to answer for */
export interface ScannedModes {
    bracketedPaste: boolean
    alternateScreen: boolean
    mouseTracking: boolean
}

const MOUSE_MODES = [9, 1000, 1002, 1003]
const ALT_SCREEN_MODES = [47, 1047, 1049]
const MAX_OSC_LENGTH = 4096

/**
 * Follows output that an unloaded terminal buffers without parsing, for what the tab shows while it
 * is hidden: bells, title changes (OSC 0/2), program status reports (OSC 7501) and a few modes. Not
 * a full VT parser: anything else is
 * read when the output is replayed into xterm.
 */
export class OutputScanner {
    private state = State.Ground
    private csi = ''
    private osc = ''
    private mouse = new Set<number>()

    constructor (public modes: ScannedModes) {
        if (modes.mouseTracking) {
            this.mouse.add(1000)
        }
    }

    /** Scans `data`; returns the bells rung, the last title set and whether a program status sequence came */
    feed (data: string): { bells: number, title?: string, programStatus?: true } {
        let bells = 0
        let title: string|undefined
        let programStatus: true|undefined
        for (let i = 0; i < data.length; i++) {
            const ch = data.charCodeAt(i)
            switch (this.state) {
                case State.Ground:
                    if (ch === 0x1b) {
                        this.state = State.Escape
                    } else if (ch === 0x07) {
                        bells++
                    } else if (ch === 0x9b) {
                        this.startCsi()
                    } else if (ch === 0x9d) {
                        this.startOsc()
                    } else if (ch === 0x90 || ch === 0x98 || ch === 0x9e || ch === 0x9f) {
                        this.state = State.String
                    }
                    break
                case State.Escape:
                    if (ch === 0x5b) {
                        this.startCsi()
                    } else if (ch === 0x5d) {
                        this.startOsc()
                    } else if (ch === 0x50 || ch === 0x58 || ch === 0x5e || ch === 0x5f) {
                        this.state = State.String
                    } else if (ch === 0x63) {
                        // RIS
                        this.modes = { bracketedPaste: false, alternateScreen: false, mouseTracking: false }
                        this.mouse.clear()
                        this.state = State.Ground
                    } else if (ch < 0x20 || ch > 0x2f) {
                        this.state = ch === 0x1b ? State.Escape : State.Ground
                    }
                    break
                case State.Csi:
                    if (ch >= 0x40 && ch <= 0x7e) {
                        this.endCsi(ch)
                        this.state = State.Ground
                    } else if (ch === 0x1b) {
                        this.state = State.Escape
                    } else if (ch === 0x07) {
                        bells++
                    } else if (this.csi.length < 256) {
                        this.csi += data[i]
                    }
                    break
                case State.Osc:
                case State.OscEscape:
                    if (ch === 0x07 || ch === 0x9c || this.state === State.OscEscape && ch === 0x5c) {
                        const separator = this.osc.indexOf(';')
                        const code = separator < 0 ? this.osc : this.osc.slice(0, separator)
                        if (code === '0' || code === '2') {
                            title = this.osc.slice(separator + 1)
                        } else if (code === '7501') {
                            programStatus = true
                        }
                        this.state = State.Ground
                    } else if (ch === 0x1b) {
                        this.state = State.OscEscape
                    } else if (this.state === State.OscEscape) {
                        // ESC cancels the string and starts a sequence
                        this.state = State.Escape
                        i--
                    } else if (this.osc.length < MAX_OSC_LENGTH) {
                        this.osc += data[i]
                    }
                    break
                case State.String:
                case State.StringEscape:
                    if (ch === 0x9c || this.state === State.StringEscape && ch === 0x5c) {
                        this.state = State.Ground
                    } else {
                        this.state = ch === 0x1b ? State.StringEscape : State.String
                    }
                    break
            }
        }
        return { bells, title, programStatus }
    }

    private startCsi () {
        this.csi = ''
        this.state = State.Csi
    }

    private startOsc () {
        this.osc = ''
        this.state = State.Osc
    }

    private endCsi (final: number) {
        if (!this.csi.startsWith('?') || final !== 0x68 && final !== 0x6c) {
            return
        }
        const set = final === 0x68
        for (const mode of this.csi.slice(1).split(';').map(Number)) {
            if (mode === 2004) {
                this.modes.bracketedPaste = set
            } else if (ALT_SCREEN_MODES.includes(mode)) {
                this.modes.alternateScreen = set
            } else if (MOUSE_MODES.includes(mode)) {
                // Each tracking mode turns the others off, and resetting any one turns tracking off
                this.mouse.clear()
                if (set) {
                    this.mouse.add(mode)
                }
            }
        }
        this.modes.mouseTracking = this.mouse.size > 0
    }
}
