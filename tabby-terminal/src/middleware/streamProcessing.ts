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
            text => this.outputToTerminal.next(stringToBytes(text)),
            line => {
                this.onTerminalInput(stringToBytes(line + '\n'))
                this.resetInputPrompt()
            },
        )
        this.started = true
    }

    feedFromSession (data: Uint8Array): void {
        if (this.options.inputMode?.startsWith('readline')) {
            if (this.inputPromptVisible) {
                this.inputReadline?.clearScreenLine()
                this.outputToTerminal.next(stringToBytes('\r'))
                this.inputPromptVisible = false
            }
        }

        data = this.replaceNewlines(data, this.options.outputNewlines)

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
        if (this.options.inputMode === 'local-echo' || this.forceEcho) {
            this.outputToTerminal.next(this.replaceNewlines(data, 'crlf'))
        }
        if (this.options.inputMode?.startsWith('readline')) {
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
        if (this.options.inputMode?.startsWith('readline') && !this.inputPromptVisible) {
            this.resetInputPrompt()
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
