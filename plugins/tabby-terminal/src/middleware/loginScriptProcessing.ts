import deepClone from 'clone-deep'
import { Logger, bytesToString, stringToBytes } from 'tabby-core'
import { SessionMiddleware } from '../api/middleware'

export interface LoginScript {
    expect: string
    send: string
    isRegex?: boolean
    optional?: boolean
}

export interface LoginScriptsOptions {
    scripts: LoginScript[]
}

export class LoginScriptProcessor extends SessionMiddleware {
    private scripts: LoginScript[]
    private remainingScripts: LoginScript[]

    private escapeSeqMap = {
        a: '\x07',
        b: '\x08',
        e: '\x1b',
        f: '\x0c',
        n: '\x0a',
        r: '\x0d',
        t: '\x09',
        v: '\x0b',
    }

    constructor (
        private logger: Logger,
        options: LoginScriptsOptions,
    ) {
        super()
        this.scripts = deepClone(options.scripts)
        this.remainingScripts = this.scripts
        for (const script of this.scripts) {
            if (!script.isRegex) {
                script.expect = this.unescape(script.expect)
            }
            script.send = this.unescape(script.send)
        }
    }

    feedFromSession (data: Uint8Array): void {
        // Decoded only while a script waits for output: usually none is left after login
        let dataString: string|null = null

        for (const script of this.remainingScripts) {
            if (!script.expect) {
                continue
            }
            dataString ??= bytesToString(data)
            let match = false
            if (script.isRegex) {
                const re = new RegExp(script.expect, 'g')
                match = re.test(dataString)
            } else {
                match = dataString.includes(script.expect)
            }

            if (match) {
                this.logger.info(`Executing script ${this.describe(script)}`)
                this.outputToSession.next(stringToBytes(script.send + '\n'))
                this.remainingScripts = this.remainingScripts.filter(x => x !== script)
            } else {
                if (script.optional) {
                    this.logger.debug(`Skipping optional script ${this.describe(script)}`)
                    this.remainingScripts = this.remainingScripts.filter(x => x !== script)
                } else {
                    break
                }
            }
        }

        super.feedFromSession(data)
    }

    executeUnconditionalScripts (): void {
        for (const script of this.remainingScripts) {
            if (!script.expect) {
                this.logger.info(`Executing script ${this.describe(script)}`)
                this.outputToSession.next(stringToBytes(script.send + '\n'))
                this.remainingScripts = this.remainingScripts.filter(x => x !== script)
            } else {
                break
            }
        }
    }

    unescape (line: string): string {
        // One pass, so that an escaped backslash can't start another escape
        return line.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|(.))/g, (_match, hex2, hex4, char) => {
            const hex = hex2 ?? hex4
            return hex ? String.fromCharCode(parseInt(hex, 16)) : this.escapeSeqMap[char] || char
        })
    }

    // Scripts often hold passwords, so logs only get the position in the list
    private describe (script: LoginScript): string {
        return `#${this.scripts.indexOf(script) + 1}`
    }
}
