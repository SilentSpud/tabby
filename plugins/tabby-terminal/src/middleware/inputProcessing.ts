import { stringToBytes } from 'tabby-core'
import { SessionMiddleware } from '../api/middleware'

/** Which bytes the Backspace key sends. */
export interface InputProcessingOptions {
    backspace: 'ctrl-h'|'ctrl-?'|'delete'|'backspace'
}

/** Middleware that rewrites a lone Backspace (DEL) in terminal input according to the profile. */
export class InputProcessor extends SessionMiddleware {
    constructor (
        private options: InputProcessingOptions,
    ) {
        super()
    }

    feedFromTerminal (data: Uint8Array): void {
        if (data.length === 1 && data[0] === 0x7f) {
            if (this.options.backspace === 'ctrl-h') {
                data = stringToBytes('\x08')
            } else if (this.options.backspace === 'ctrl-?') {
                data = stringToBytes('\x7f')
            } else if (this.options.backspace === 'delete') {
                data = stringToBytes('\x1b[3~')
            } else {
                data = stringToBytes('\x7f')
            }
        }
        this.outputToSession.next(data)
    }
}
