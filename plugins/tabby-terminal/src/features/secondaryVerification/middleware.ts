import { SessionMiddleware } from '../../api/middleware'
import { CursorLine } from './cursorLine'
import { SecondaryVerificationRule, VerificationSession, VerificationTarget, promptMatches } from './rules'

/**
 * How long the output must stay quiet after a matching prompt: a prompt waits for input, while
 * text that only passes through (a `cat` of a file) is followed by more output at once.
 */
export const PROMPT_QUIET_DELAY = 300

export interface TerminalVerificationContext {
    session: VerificationSession
    target (): VerificationTarget
    /** The answer, unlocking the vault first if needed; null if there is none */
    answer (rule: SecondaryVerificationRule, target: VerificationTarget): Promise<string|null>
    /** Tells the user the rule answered; never shows the answer */
    entered (rule: SecondaryVerificationRule): void
    /**
     * The cursor's line as the terminal shows it: null in the alternate screen, undefined when
     * there's no screen to read
     */
    screenLine? (): string|null|undefined
}

/** Types a rule's answer at a matching prompt in the terminal output */
export class SecondaryVerificationMiddleware extends SessionMiddleware {
    private line = new CursorLine()
    /** Bumped by any output or input: a pending answer goes only to the prompt it was found for */
    private generation = 0
    private timer: ReturnType<typeof setTimeout>|null = null
    private closed = false

    constructor (private context: TerminalVerificationContext) { super() }

    feedFromSession (data: Uint8Array): void {
        this.outputToTerminal.next(data)
        this.line.push(data)
        this.generation++
        this.cancelPending()
        const text = this.line.text()
        if (text && this.context.session.find(text, 'terminal', this.context.target())) {
            const generation = this.generation
            this.timer = setTimeout(() => this.answer(generation), PROMPT_QUIET_DELAY)
        }
    }

    feedFromTerminal (data: Uint8Array): void {
        // the user is answering (or doing something else) themselves
        this.generation++
        this.cancelPending()
        this.outputToSession.next(data)
    }

    private cancelPending (): void {
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
    }

    private async answer (generation: number): Promise<void> {
        this.timer = null
        const text = this.line.text()
        const screen = this.context.screenLine?.()
        if (this.closed || generation !== this.generation || !text || screen === null) {
            return
        }
        const target = this.context.target()
        const rule = this.context.session.find(text, 'terminal', target)
        if (!rule || screen !== undefined && !promptMatches(rule, screen)) {
            return
        }
        // before the vault (maybe an unlock dialog): whatever happens, this rule is used up
        this.context.session.markFired(rule)
        const value = await this.context.answer(rule, target).catch(() => null)
        if (value == null || this.closed || generation !== this.generation) {
            return
        }
        this.outputToSession.next(new TextEncoder().encode(value + '\r'))
        this.context.entered(rule)
    }

    close (): void {
        this.closed = true
        this.cancelPending()
        super.close()
    }
}
