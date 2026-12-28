import { SessionMiddleware } from '../../api/middleware'
import { CursorLine } from '../../promptLine'
import { SecondaryVerificationRule, VerificationSession, VerificationTarget, promptMatches, windowMs } from './rules'

/**
 * How long the output must stay quiet after a matching prompt: a prompt waits for input, while
 * text that only passes through (a `cat` of a file) is followed by more output at once.
 */
export const PROMPT_QUIET_DELAY = 300

export interface TerminalVerificationContext {
    session: VerificationSession
    /**
     * The configured rules. When given, output is only read while an enabled terminal rule's
     * window is open, and the target is worked out only for a matching prompt
     */
    rules? (): SecondaryVerificationRule[]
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
    /** Every terminal rule's window is over: output only passes through from now on */
    private expired = false

    constructor (private context: TerminalVerificationContext) { super() }

    /** Passes output through unchanged and, when it ends in a prompt a rule matches and stays quiet, sends that rule's answer to the session. */
    feedFromSession (data: Uint8Array): void {
        this.outputToTerminal.next(data)
        if (this.expired) {
            return
        }
        this.generation++
        this.cancelPending()
        const rules = this.terminalRules()
        if (rules?.length === 0) {
            // Windows only close: a rule enabled or lengthened later applies to the next session
            this.expired = true
            this.line.reset()
            return
        }
        this.line.push(data)
        const text = this.line.text()
        if (!text || rules && !rules.some(rule => promptMatches(rule, text))) {
            return
        }
        if (this.context.session.find(text, 'terminal', this.context.target())) {
            const generation = this.generation
            this.timer = setTimeout(() => this.answer(generation), PROMPT_QUIET_DELAY)
        }
    }

    /** Passes input to the session and drops any pending automatic answer. */
    feedFromTerminal (data: Uint8Array): void {
        // the user is answering (or doing something else) themselves
        this.generation++
        this.cancelPending()
        this.outputToSession.next(data)
    }

    /** Enabled terminal rules whose window is still open; undefined without `rules()` */
    private terminalRules (): SecondaryVerificationRule[]|undefined {
        const elapsed = Date.now() - this.context.session.startedAt
        return this.context.rules?.().filter(rule =>
            rule.enabled &&
            rule.channels?.includes('terminal') &&
            !this.context.session.hasFired(rule) &&
            elapsed <= windowMs(rule),
        )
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

    /** Drops any pending answer and closes the stage. */
    close (): void {
        this.closed = true
        this.cancelPending()
        super.close()
    }
}
