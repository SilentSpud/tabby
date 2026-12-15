import { Injectable, Backend, ConfigService, NotificationsService, TranslateService, concatBytes, stringToBytes } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent, XTermFrontend, SessionMiddleware, PromptLineMatcher } from 'tabby-terminal'
import { SSHTabComponent, PasswordStorageService } from 'tabby-ssh'
import { TerminalTabComponent } from 'tabby-local'
import { matchSudoPrompt } from './promptMatcher'
import { NestingTracker, ScreenLine } from './commandLine'
import { LocalSudoContext, SSHSudoContext, SudoSessionContext } from './context'
import { SudoPasswordStorage } from './storage'
import { SudoTarget, describeTarget } from './target'
import { matchesAltScreen } from './config'

const PASTE_HINT_LABEL = ' Tabby '
const PASTE_HINT_TEXT = 'Press Enter to paste saved password'
/** Black on bright black, then gray (what `ansi-colors` produced) */
const PASTE_HINT = `\x1b[30m\x1b[100m${PASTE_HINT_LABEL}\x1b[49m\x1b[39m \x1b[90m${PASTE_HINT_TEXT}\x1b[39m`
const PASTE_HINT_LENGTH = PASTE_HINT_LABEL.length + 1 + PASTE_HINT_TEXT.length

/**
 * How long sudo gets to reject a typed password before Tabby offers to save it. A rejection
 * takes about two seconds (PAM's failure delay) and is followed by a new prompt or an error.
 */
export const SAVE_OFFER_DELAY = 4000
/** Output after a typed password that means sudo rejected it */
const SUDO_FAILURE = /^(?:sudo(?:-rs)?: |Sorry, try again\.)|incorrect password|Authentication fail/i
/** Output chunks longer than this aren't a command line being edited (nor sudo's reply): skipped */
const MAX_TRACKED_CHUNK = 64 * 1024

/** What the middleware stores passwords in */
export interface SudoPasswordStore {
    load (target: SudoTarget): Promise<string|null>
    save (target: SudoTarget, password: string): Promise<void>
}

/** Asks whether to save a password typed for this target */
export type AskToSave = (target: SudoTarget) => Promise<boolean>

function targetKey (target: SudoTarget): string {
    return `${target.user}\u0000${target.host}`
}

/** A sudo prompt waiting for its password */
interface ActivePrompt {
    target: Promise<SudoTarget|null>
    /** The bytes typed so far; null once the input stops looking like a typed password */
    typed: number[]|null
    /** The password already known for the target (null: none, or the lookup failed) */
    known: Promise<string|null>
}

export class AutoSudoPasswordMiddleware extends SessionMiddleware {
    private pendingPasswordToPaste: string | null = null
    private pendingTarget: SudoTarget | null = null
    private pasteHint = PASTE_HINT
    private pasteHintLength = PASTE_HINT_LENGTH
    /** Drawn with the cursor saved and restored: a full-screen program keeps its own cursor position */
    private pasteHintInPlace = false
    /** Also tells whether a full-screen program runs: Enter there doesn't submit a command line */
    private promptMatcher: PromptLineMatcher<string>
    private promptGeneration = 0
    private closed = false

    private commands = new NestingTracker()
    private screenLine = new ScreenLine()
    private screenDecoder = new TextDecoder()
    /** Printable input since the last Enter, outside password prompts */
    private typedLine: number[] = []
    private inputEscape = false
    private prompt: ActivePrompt|null = null
    /** The target whose saved password was pasted last, until the next command line */
    private pastedTarget: string|null = null
    /** Targets whose saved password sudo rejected in this session: not offered again */
    private rejected = new Set<string>()
    private pendingSave: { target: SudoTarget, password: string, timer: ReturnType<typeof setTimeout> }|null = null

    constructor (
        private context: SudoSessionContext,
        private storage: SudoPasswordStore,
        private askToSave: AskToSave = async () => false,
        /** Whether prompts on the alternate screen (tmux, screen) count too; read live */
        private matchAltScreen: () => boolean = () => false,
    ) {
        super()
        this.promptMatcher = new PromptLineMatcher(matchSudoPrompt, () => this.matchAltScreen())
    }

    feedFromSession (data: Uint8Array): void {
        if (data.includes(10) || data.includes(13)) {
            this.promptGeneration++
            this.prompt = null
            if (this.pendingPasswordToPaste) {
                // Enter no longer pastes, so don't leave the offer on screen
                this.clearPasteHint()
                this.pendingPasswordToPaste = null
            }
        }
        this.trackOutput(data)
        const username = this.promptMatcher.push(data)
        if (username !== null) {
            this.handlePrompt(username)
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
                this.pastedTarget = this.pendingTarget && targetKey(this.pendingTarget)
                this.pendingPasswordToPaste = null
                this.pendingTarget = null
                this.prompt = null
                return
            } else {
                this.pendingPasswordToPaste = null
                this.pendingTarget = null
            }
        }
        this.trackInput(data)
        this.outputToSession.next(data)
    }

    private clearPasteHint (): void {
        if (this.pasteHintInPlace) {
            this.outputToTerminal.next(stringToBytes(`\x1b7${' '.repeat(this.pasteHintLength)}\x1b8`))
            return
        }
        const backspaces = new Uint8Array(this.pasteHintLength).fill(8) // backspace
        const spaces = new Uint8Array(this.pasteHintLength).fill(32) // space
        this.outputToTerminal.next(concatBytes([backspaces, spaces, backspaces]))
    }

    /** Follows the screen line (for the command line being typed) and, when needed, whole output lines */
    private trackOutput (data: Uint8Array): void {
        if (!this.context.tracksCommandLines && !this.pendingSave) {
            return
        }
        if (data.length > MAX_TRACKED_CHUNK) {
            this.screenDecoder = new TextDecoder()
            this.screenLine.reset()
            return
        }
        const lineBreak = data.lastIndexOf(10)
        if (lineBreak >= 0 && !this.commands.nested && !this.pendingSave) {
            // nobody needs the finished lines: like the prompt matcher, only decode the last one
            this.screenDecoder.decode()
            this.screenLine.reset()
            data = data.subarray(lineBreak + 1)
        }
        for (const line of this.screenLine.feed(this.screenDecoder.decode(data, { stream: true }))) {
            this.commands.outputLine(line)
            if (this.pendingSave && SUDO_FAILURE.test(line.trim())) {
                this.discardPendingSave()
            }
        }
    }

    private trackInput (data: Uint8Array): void {
        for (const byte of data) {
            if (this.prompt) {
                const typed = this.prompt.typed
                if (byte === 13 || byte === 10) {
                    this.submitPassword()
                } else if (typed === null) {
                    continue
                } else if (byte === 0x7f || byte === 8) {
                    while (typed.length && (typed[typed.length - 1] & 0xc0) === 0x80) {
                        typed.pop() // continuation bytes of the last character
                    }
                    typed.pop()
                } else if (byte === 0x15) { // Ctrl-U
                    typed.length = 0
                } else if (byte < 0x20) {
                    this.prompt.typed = null // Ctrl-C, escape sequences: not a password being typed
                } else {
                    typed.push(byte)
                }
                continue
            }
            if (!this.context.tracksCommandLines) {
                continue
            }
            if (this.inputEscape) {
                // skip an escape sequence (arrow keys etc.) up to its final letter
                this.inputEscape = !(byte >= 0x40 && byte <= 0x7e && byte !== 0x5b && byte !== 0x4f)
            } else if (byte === 13 || byte === 10) {
                this.submitCommandLine()
            } else if (byte === 0x1b) {
                this.inputEscape = true
            } else if (byte === 0x7f || byte === 8) {
                this.typedLine.pop()
            } else if (byte === 3 || byte === 0x15) { // Ctrl-C, Ctrl-U
                this.typedLine = []
            } else if (byte >= 0x20 && this.typedLine.length < 4096) {
                this.typedLine.push(byte)
            }
        }
    }

    private submitCommandLine (): void {
        if (this.promptMatcher.altScreen) {
            this.typedLine = []
            return
        }
        const typed = new TextDecoder().decode(new Uint8Array(this.typedLine))
        // what the screen shows covers history and completion, what was typed covers a slow echo
        this.commands.submit(`${this.screenLine.text()}\n${typed}`)
        this.typedLine = []
        this.pastedTarget = null
    }

    private submitPassword (): void {
        const prompt = this.prompt!
        this.prompt = null
        if (!prompt.typed?.length) {
            return
        }
        const password = new TextDecoder().decode(new Uint8Array(prompt.typed))
        prompt.typed.fill(0)
        Promise.all([prompt.target, prompt.known]).then(([target, known]) => {
            if (target && !this.closed && password !== known) {
                this.startPendingSave(target, password)
            }
        }, () => null)
    }

    private startPendingSave (target: SudoTarget, password: string): void {
        this.discardPendingSave()
        const timer = setTimeout(() => {
            this.pendingSave = null
            this.offerToSave(target, password)
        }, SAVE_OFFER_DELAY)
        this.pendingSave = { target, password, timer }
    }

    private discardPendingSave (): void {
        if (this.pendingSave) {
            clearTimeout(this.pendingSave.timer)
            this.pendingSave = null
        }
    }

    private async offerToSave (target: SudoTarget, password: string): Promise<void> {
        try {
            if (!this.closed && await this.askToSave(target)) {
                await this.storage.save(target, password)
                this.rejected.delete(targetKey(target))
            }
        } catch (error) {
            console.warn('Could not save the sudo password', error)
        }
    }

    async handlePrompt (username: string): Promise<void> {
        const generation = ++this.promptGeneration
        // A new prompt right after a password means sudo didn't take it
        this.discardPendingSave()
        if (this.pastedTarget) {
            this.rejected.add(this.pastedTarget)
            this.pastedTarget = null
        }
        const altScreen = this.promptMatcher.altScreen
        const target = this.context.resolve(username, this.commands, altScreen).catch(() => null)
        const known = target.then(async resolved => {
            if (!resolved || this.rejected.has(targetKey(resolved))) {
                return null
            }
            return await this.storage.load(resolved) ?? await this.context.fallbackPassword?.(resolved) ?? null
        })
        this.prompt = { target, typed: [], known: known.catch(() => null) }
        try {
            const pw = await known
            const resolved = await target
            if (!this.closed && generation === this.promptGeneration && pw && resolved) {
                this.pasteHintInPlace = altScreen
                this.outputToTerminal.next(stringToBytes(altScreen ? `\x1b7${this.pasteHint}\x1b8` : this.pasteHint))
                this.pendingPasswordToPaste = pw
                this.pendingTarget = resolved
            }
        } catch (error) {
            console.warn('Could not load saved sudo password', error)
        }
    }

    close (): void {
        this.closed = true
        this.promptGeneration++
        this.pendingPasswordToPaste = null
        this.pendingTarget = null
        this.prompt = null
        this.discardPendingSave()
        this.promptMatcher.reset()
        super.close()
    }
}

@Injectable()
export class AutoSudoPasswordDecorator extends TerminalDecorator {
    constructor (
        private ps: PasswordStorageService,
        private storage: SudoPasswordStorage,
        private backend: Backend,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private config: ConfigService,
    ) {
        super()
    }

    private askToSave = (target: SudoTarget): Promise<boolean> => this.notifications.ask(
        this.translate.instant('Save the sudo password for {target}?', { target: describeTarget(target) }),
        this.translate.instant('Tabby will offer it at the next sudo prompt for this user on this host.'),
        this.translate.instant('Save'),
    )

    private createContext (tab: BaseTerminalTabComponent<any>): SudoSessionContext|null {
        if (tab instanceof SSHTabComponent) {
            return new SSHSudoContext(tab.profile, this.ps, () => tab.sshSession?.authUsername)
        }
        if (tab instanceof TerminalTabComponent && tab.session) {
            return new LocalSudoContext(tab.session, this.backend)
        }
        return null
    }

    private attachToSession (tab: BaseTerminalTabComponent<any>) {
        const context = tab.session && this.createContext(tab)
        if (!context) {
            return
        }
        tab.session!.middleware.unshift(new AutoSudoPasswordMiddleware(
            context, this.storage, this.askToSave,
            () => matchesAltScreen(this.config.store, tab.profile.id),
        ))
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!(tab.frontend instanceof XTermFrontend) || !(tab instanceof SSHTabComponent || tab instanceof TerminalTabComponent)) {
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
