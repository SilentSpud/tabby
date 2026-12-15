import type { SecondaryVerificationRule, VerificationAnswer } from 'tabby-terminal'

export interface KeyboardInteractivePromptInfo {
    prompt: string
    echo?: boolean
    /** Looks like the account password */
    isPassword: boolean
}

export type KeyboardInteractiveAnswerSource =
    | { kind: 'rule', rule: SecondaryVerificationRule, answer: VerificationAnswer }
    | { kind: 'password' }

export interface KeyboardInteractivePlan {
    /** What answers each prompt, if anything */
    sources: (KeyboardInteractiveAnswerSource|null)[]
    /** Send without asking: every prompt has an answer and none is a repeat */
    automatic: boolean
    /** Responses to send, or to prefill when asking */
    responses: string[]
}

export interface KeyboardInteractiveAnswerer {
    /** The first rule that may answer this prompt now (not fired yet, in its window, for this target) */
    findRule (prompt: string): SecondaryVerificationRule|null
    answer (rule: SecondaryVerificationRule): Promise<VerificationAnswer|null>
    savedPassword: string|null
    /** The saved password was already sent once in this login */
    passwordAnswered: boolean
}

/**
 * Decides how to answer one round of keyboard-interactive prompts. Rules come first, then the
 * saved password for password prompts. When the round can't be answered whole, answers are only
 * prefilled where they don't show in clear: one-time codes, and prompts that don't echo.
 */
export async function planKeyboardInteractiveAnswers (
    prompts: KeyboardInteractivePromptInfo[],
    answerer: KeyboardInteractiveAnswerer,
): Promise<KeyboardInteractivePlan> {
    const sources: (KeyboardInteractiveAnswerSource|null)[] = []
    for (const p of prompts) {
        const rule = answerer.findRule(p.prompt)
        const answer = rule ? await answerer.answer(rule) : null
        if (rule && answer) {
            sources.push({ kind: 'rule', rule, answer })
        } else if (p.isPassword && answerer.savedPassword != null) {
            sources.push({ kind: 'password' })
        } else {
            sources.push(null)
        }
    }
    const automatic = sources.every(s => s != null) && !(answerer.passwordAnswered && sources.some(s => s?.kind === 'password'))
    const responses = sources.map((s, i) => {
        if (s?.kind === 'rule' && (automatic || s.answer.refresh || !prompts[i].echo)) {
            return s.answer.value
        }
        if (s?.kind === 'password') {
            return answerer.savedPassword!
        }
        return ''
    })
    return { sources, automatic, responses }
}

/** After the user answered a prefilled round: one-time codes left as they were, refreshed */
export async function refreshPrefilledCodes (plan: KeyboardInteractivePlan, responses: string[]): Promise<string[]> {
    return Promise.all(responses.map(async (r, i) => {
        const source = plan.sources[i]
        if (source?.kind === 'rule' && source.answer.refresh && r === plan.responses[i]) {
            return source.answer.refresh()
        }
        return r
    }))
}
