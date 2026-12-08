import { Injectable, concatBytes, stringToBytes } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent, XTermFrontend, SessionMiddleware } from 'tabby-terminal'
import { SSHProfile, SSHTabComponent, PasswordStorageService } from 'tabby-ssh'
import { SudoPromptMatcher } from './promptMatcher'

const PASTE_HINT_LABEL = ' Tabby '
const PASTE_HINT_TEXT = 'Press Enter to paste saved password'
/** Black on bright black, then gray (what `ansi-colors` produced) */
const PASTE_HINT = `\x1b[30m\x1b[100m${PASTE_HINT_LABEL}\x1b[49m\x1b[39m \x1b[90m${PASTE_HINT_TEXT}\x1b[39m`
const PASTE_HINT_LENGTH = PASTE_HINT_LABEL.length + 1 + PASTE_HINT_TEXT.length

export class AutoSudoPasswordMiddleware extends SessionMiddleware {
    private pendingPasswordToPaste: string | null = null
    private pasteHint = PASTE_HINT
    private pasteHintLength = PASTE_HINT_LENGTH
    private promptMatcher = new SudoPromptMatcher()
    private promptGeneration = 0
    private closed = false

    constructor (
        private profile: SSHProfile,
        private ps: PasswordStorageService,
    ) { super() }

    feedFromSession (data: Uint8Array): void {
        if (data.includes(10) || data.includes(13)) {
            this.promptGeneration++
            if (this.pendingPasswordToPaste) {
                // Enter no longer pastes, so don't leave the offer on screen
                this.clearPasteHint()
                this.pendingPasswordToPaste = null
            }
        }
        const username = this.promptMatcher.push(data)
        if (username !== null) {
            this.handlePrompt(username || this.profile.options.user)
        }
        this.outputToTerminal.next(data)
    }

    feedFromTerminal (data: Uint8Array): void {
        this.promptGeneration++
        this.promptMatcher.reset()
        if (this.pendingPasswordToPaste) {
            this.clearPasteHint()
            if (data.length === 1 && data[0] === 13) { // Enter key
                this.outputToSession.next(stringToBytes(this.pendingPasswordToPaste + '\n'))
                this.pendingPasswordToPaste = null
                return
            } else {
                this.pendingPasswordToPaste = null
            }
        }
        this.outputToSession.next(data)
    }

    private clearPasteHint (): void {
        const backspaces = new Uint8Array(this.pasteHintLength).fill(8) // backspace
        const spaces = new Uint8Array(this.pasteHintLength).fill(32) // space
        this.outputToTerminal.next(concatBytes([backspaces, spaces, backspaces]))
    }

    async handlePrompt (username: string): Promise<void> {
        const generation = ++this.promptGeneration
        try {
            const pw = await this.ps.loadPassword(this.profile, username)
            if (!this.closed && generation === this.promptGeneration && pw) {
                this.outputToTerminal.next(stringToBytes(this.pasteHint))
                this.pendingPasswordToPaste = pw
            }
        } catch (error) {
            console.warn('Could not load saved sudo password', error)
        }
    }

    close (): void {
        this.closed = true
        this.promptGeneration++
        this.pendingPasswordToPaste = null
        this.promptMatcher.reset()
        super.close()
    }
}

@Injectable()
export class AutoSudoPasswordDecorator extends TerminalDecorator {
    constructor (
        private ps: PasswordStorageService,
    ) {
        super()
    }

    private attachToSession (tab: SSHTabComponent) {
        if (!tab.session) {
            return
        }
        tab.session.middleware.unshift(new AutoSudoPasswordMiddleware(tab.profile, this.ps))
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!(tab.frontend instanceof XTermFrontend) || !(tab instanceof SSHTabComponent)) {
            return
        }

        setTimeout(() => {
            this.attachToSession(tab)
            this.subscribeUntilDetached(tab, tab.sessionChanged$.subscribe(() => {
                this.attachToSession(tab)
            }))
        })
    }
}
