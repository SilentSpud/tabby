import colors from 'ansi-colors'
import { interval, debounce } from 'rxjs'
import { bytesToString, concatBytes, hexToBytes, replaceBytes, stringToBytes } from 'tabby-core'
import { SessionMiddleware } from '../api/middleware'
import { hexdump } from './hexdump'
import { LineEditor } from './lineEditor'

export type InputMode = null | 'local-echo' | 'readline' | 'readline-hex'
export type OutputMode = null | 'hex'
export type NewlineMode = null | 'strip' | 'cr' | 'lf' | 'crlf' | 'implicit_cr' | 'implicit_lf'

export interface StreamProcessingOptions {
    inputMode: InputMode
    inputNewlines: NewlineMode
    outputMode: OutputMode
    outputNewlines: NewlineMode
}

export class TerminalStreamProcessor extends SessionMiddleware {
    forceEcho = false
    /** The other side echoes the input itself, or hides it: nothing typed is shown locally */
    private remoteEcho = false
    /** The other side takes single keys rather than whole lines */
    private remoteCharacterMode = false
    private inputReadline: LineEditor|null = null
    private inputPromptVisible = false
    private started = false

    constructor (private options: StreamProcessingOptions) {
        super()
        this.outputToTerminal$.pipe(debounce(() => interval(500))).subscribe(() => {
            if (this.started) {
                this.onOutputSettled()
            }
        })
    }

    start (): void {
        this.inputReadline = new LineEditor(
            this.options.inputMode === 'readline-hex' ? 'hex> ' : '> ',
            text => {
                if (!this.inputHidden) {
                    this.outputToTerminal.next(stringToBytes(text))
                }
            },
            line => {
                this.onTerminalInput(stringToBytes(line + '\n'))
                if (!this.inputHidden) {
                    this.resetInputPrompt()
                }
            },
        )
        this.inputReadline.hidden = this.inputHidden
        this.started = true
    }

    /** Follows what the other side negotiated (telnet ECHO and SUPPRESS-GO-AHEAD) */
    setRemoteMode (mode: { echo?: boolean, character?: boolean }): void {
        const wasHidden = this.inputHidden
        this.remoteEcho = mode.echo ?? this.remoteEcho
        this.remoteCharacterMode = mode.character ?? this.remoteCharacterMode

        if (this.inputHidden) {
            this.clearInputPrompt()
        }
        if (this.inputReadline) {
            this.inputReadline.hidden = this.inputHidden
            if (this.inputPassthrough) {
                // Typed ahead: the other side does the editing from here
                const line = this.inputReadline.takeLine()
                if (line) {
                    this.outputToSession.next(stringToBytes(line))
                }
            } else if (wasHidden && !this.inputHidden) {
                // An unfinished password must not show up at the prompt
                this.inputReadline.takeLine()
            }
        }
    }

    feedFromSession (data: Uint8Array): void {
        this.clearInputPrompt()

        if (this.options.outputNewlines === 'crlf' && this.remoteEcho && this.remoteCharacterMode) {
            // A shell redraws its line after a lone CR, which must not become a new line
            data = replaceBytes(replaceBytes(data, '\r\n', '\n'), '\n', '\r\n')
        } else {
            data = this.replaceNewlines(data, this.options.outputNewlines)
        }

        if (this.options.outputMode === 'hex') {
            this.outputToTerminal.next(concatBytes([
                stringToBytes('\r\n'),
                stringToBytes(hexdump(data, {
                    group: 1,
                    gutter: 4,
                    divide: colors.gray(' ｜ '),
                    emptyHuman: colors.gray('╳'),
                }).replaceAll('\n', '\r\n')),
                stringToBytes('\r\n\n'),
            ]))
        } else {
            this.outputToTerminal.next(data)
        }
    }

    feedFromTerminal (data: Uint8Array): void {
        if (this.options.inputMode === 'local-echo' && !this.remoteEcho || this.forceEcho) {
            this.outputToTerminal.next(this.replaceNewlines(data, 'crlf'))
        }
        if (this.inputPassthrough) {
            // Enter is a CR here; telnet wants CR LF unless the profile says otherwise
            data = replaceBytes(replaceBytes(data, '\r\n', '\n'), '\r', '\n')
            this.outputToSession.next(this.replaceNewlines(data, this.options.inputNewlines ?? 'crlf'))
        } else if (this.options.inputMode?.startsWith('readline')) {
            this.inputReadline?.feed(data)
        } else {
            this.onTerminalInput(data)
        }
    }

    resize (): void {
        if (this.options.inputMode?.startsWith('readline') && this.inputPromptVisible) {
            this.inputReadline?.refresh()
        }
    }

    close (): void {
        this.inputReadline = null
        super.close()
    }

    /** Hex input is always shown: it is not what the other side would echo */
    private get inputHidden (): boolean {
        return this.options.inputMode === 'readline' && this.remoteEcho
    }

    private get inputPassthrough (): boolean {
        return this.inputHidden && this.remoteCharacterMode
    }

    private onTerminalInput (data: Uint8Array) {
        if (this.options.inputMode === 'readline-hex') {
            const tokens = bytesToString(data).split(/\s/g)
            data = concatBytes(tokens.filter(t => !!t).map(t => {
                if (t.startsWith('0x')) {
                    t = t.substring(2)
                }
                return hexToBytes(t)
            }))
        }

        data = this.replaceNewlines(data, this.options.inputNewlines)
        this.outputToSession.next(data)
    }

    private onOutputSettled () {
        if (this.options.inputMode?.startsWith('readline') && !this.inputHidden && !this.inputPromptVisible) {
            this.resetInputPrompt()
        }
    }

    private clearInputPrompt () {
        if (this.inputPromptVisible) {
            this.outputToTerminal.next(stringToBytes('\x1b[2K\r'))
            this.inputPromptVisible = false
        }
    }

    private resetInputPrompt () {
        this.outputToTerminal.next(stringToBytes('\r\n'))
        this.inputReadline?.prompt()
        this.inputPromptVisible = true
    }

    private replaceNewlines (data: Uint8Array, mode?: NewlineMode): Uint8Array {
        if (!mode) {
            return data
        } else if (mode === 'implicit_cr') {
            return replaceBytes(data, '\n', '\r\n')
        } else if (mode === 'implicit_lf') {
            return replaceBytes(data, '\r', '\r\n')
        }

        data = replaceBytes(data, '\r\n', '\n')
        data = replaceBytes(data, '\r', '\n')
        const replacement = {
            strip: '',
            cr: '\r',
            lf: '\n',
            crlf: '\r\n',
        }[mode]
        return replaceBytes(data, '\n', replacement)
    }
}
