/**
 * Automatic secondary verification: rules that answer a second-factor prompt (a one-time code,
 * a bastion's passcode, a second login) from the vault. The rules live in the config and hold
 * only references to vault entries, never the secrets.
 */
import { MAX_PROMPT_LENGTH } from '../../promptLine'
import { OTP_PROMPT_PATTERN } from './otp'

/** Marks a translation key; tabby-core's `_`, kept local so the unit tests load this without the app */
const _ = (key: string): string => key

/** SSH keyboard-interactive prompts, or a prompt printed in the terminal */
export type VerificationChannel = 'keyboard-interactive'|'terminal'

/** Connection types a rule can be limited to */
export const VERIFICATION_CONNECTION_TYPES = ['ssh', 'local', 'telnet', 'serial']

/** What answers the prompt */
export type VerificationAnswerSource =
    /** The authenticator secret stored for this SSH connection (`ssh:otp`), under the key its provider gives */
    | { kind: 'connection-otp' }
    /** A vault secret; an authenticator secret answers with its current code */
    | { kind: 'vault', type: string, key: Record<string, unknown> }

/** A rule that answers a second-factor prompt from the vault. It holds a reference to the secret, never the secret. */
export interface SecondaryVerificationRule {
    id: string
    name: string
    enabled: boolean
    /** Text the prompt contains, or a regular expression */
    prompt: string
    regex: boolean
    caseSensitive?: boolean
    /** Seconds after the session started (or the login began) during which the rule may fire */
    windowSeconds: number
    channels: VerificationChannel[]
    /** Profile IDs; empty for any */
    profiles: string[]
    /** Connection (profile) types; empty for any */
    types: string[]
    /** Glob (`*`, `?`); empty for any */
    host: string
    /** Empty for any */
    port: number|null
    /** Glob (`*`, `?`); empty for any */
    user: string
    answer: VerificationAnswerSource
}

/** Where a prompt was seen */
export interface VerificationTarget {
    type: string
    profileId?: string|null
    host?: string|null
    port?: number|null
    user?: string|null
    /** The vault key of this connection's own authenticator secret, from its provider */
    connectionKey?: Record<string, unknown>|null
}

export const DEFAULT_WINDOW_SECONDS = 60
/** The `id` of {@link BUILTIN_OTP_RULE}. */
export const BUILTIN_OTP_RULE_ID = 'ssh-authenticator'

/**
 * Answers one-time code prompts at SSH login from the authenticator secret saved for the
 * connection, as Tabby did before rules existed. Logins can wait on a host key or a password
 * prompt first, so its window is longer than a new rule's.
 */
export const BUILTIN_OTP_RULE: SecondaryVerificationRule = {
    id: BUILTIN_OTP_RULE_ID,
    name: '',
    enabled: true,
    prompt: OTP_PROMPT_PATTERN,
    regex: true,
    caseSensitive: false,
    windowSeconds: 300,
    channels: ['keyboard-interactive'],
    profiles: [],
    types: ['ssh'],
    host: '',
    port: null,
    user: '',
    answer: { kind: 'connection-otp' },
}

const DEFAULT_PORTS: Record<string, number> = { ssh: 22, telnet: 23 }

export function newRule (id: string): SecondaryVerificationRule {
    return {
        id,
        name: '',
        enabled: true,
        prompt: '',
        regex: false,
        caseSensitive: false,
        windowSeconds: DEFAULT_WINDOW_SECONDS,
        // Terminal output is anyone's to write; that channel is opted into per rule
        channels: ['keyboard-interactive'],
        profiles: [],
        types: [],
        host: '',
        port: null,
        user: '',
        answer: { kind: 'vault', type: '', key: {} },
    }
}

/** The prompt as a RegExp, or an error message (a translation key) */
export function compilePrompt (rule: Pick<SecondaryVerificationRule, 'prompt'|'regex'|'caseSensitive'>): RegExp|string {
    if (!rule.prompt) {
        return _('Enter the prompt to answer')
    }
    const flags = rule.caseSensitive ? '' : 'i'
    if (!rule.regex) {
        return new RegExp(rule.prompt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
    }
    try {
        return new RegExp(rule.prompt, flags)
    } catch {
        return _('Not a valid regular expression')
    }
}

const compiled = new WeakMap<object, { source: string, regex: boolean, caseSensitive: boolean, result: RegExp|string }>()

/** Whether `text` matches the rule's prompt. False for an invalid expression or overlong text; targets and time are not checked. */
export function promptMatches (rule: SecondaryVerificationRule, text: string): boolean {
    if (!text || text.length > MAX_PROMPT_LENGTH) {
        return false
    }
    let entry = compiled.get(rule)
    if (entry?.source !== rule.prompt || entry.regex !== rule.regex || entry.caseSensitive !== !!rule.caseSensitive) {
        entry = { source: rule.prompt, regex: rule.regex, caseSensitive: !!rule.caseSensitive, result: compilePrompt(rule) }
        compiled.set(rule, entry)
    }
    return typeof entry.result !== 'string' && entry.result.test(text)
}

/** A whole-value, case-insensitive match of `*` and `?` wildcards */
export function globMatches (glob: string, value: string): boolean {
    const pattern = glob.trim().split('*').map(part => part.split('?').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.')).join('.*')
    return new RegExp(`^${pattern}$`, 'i').test(value)
}

/**
 * Whether a host pattern names specific hosts. Without wildcards it names one. With them it needs
 * two dot-separated labels free of wildcards (`*.example.com`, `10.0.0.*`): one alone (`*.com`,
 * `example.*`, `*a*`) still matches names anyone can register or point at a server.
 */
export function hostPatternIsSpecific (host: string): boolean {
    const labels = host.trim().split('.')
    const literal = labels.filter(label => label && !/[*?]/.test(label))
    return literal.length === labels.length ? !!host.trim() : literal.length >= 2
}

/**
 * Why a rule doesn't name the connections it trusts, or null when it does. The remote side writes
 * the prompt, so a vault secret is only typed for a profile or host the user picked; a
 * connection's own authenticator secret is already tied to that connection.
 */
export function ruleScopeProblem (rule: SecondaryVerificationRule): 'unscoped'|'broad-host'|null {
    if (rule.answer?.kind === 'connection-otp' || rule.profiles?.length) {
        return null
    }
    if (!rule.host?.trim()) {
        return 'unscoped'
    }
    return hostPatternIsSpecific(rule.host) ? null : 'broad-host'
}

export function ruleIsScoped (rule: SecondaryVerificationRule): boolean {
    return ruleScopeProblem(rule) === null
}

/** Whether the rule is scoped narrowly enough to be used at all and applies to `target`. Ignores the prompt and the time window. */
export function ruleMatchesTarget (rule: SecondaryVerificationRule, target: VerificationTarget): boolean {
    if (!ruleIsScoped(rule)) {
        return false
    }
    if (rule.profiles?.length && !rule.profiles.includes(target.profileId ?? '')) {
        return false
    }
    if (rule.types?.length && !rule.types.includes(target.type)) {
        return false
    }
    // a rule that names a host or user never matches a target without one
    if (rule.host?.trim() && !(target.host && globMatches(rule.host, target.host))) {
        return false
    }
    if (rule.port != null && rule.port !== (target.port ?? DEFAULT_PORTS[target.type])) {
        return false
    }
    if (rule.user?.trim() && !(target.user && globMatches(rule.user, target.user))) {
        return false
    }
    if (rule.answer?.kind === 'connection-otp' && !target.connectionKey) {
        return false
    }
    return true
}

export function windowMs (rule: SecondaryVerificationRule): number {
    const seconds = Number(rule.windowSeconds)
    return (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_WINDOW_SECONDS) * 1000
}

/** The rules the settings' test field reports for `text`, ignoring targets and time */
export function rulesMatchingPrompt (rules: SecondaryVerificationRule[], text: string, channel?: VerificationChannel): SecondaryVerificationRule[] {
    return rules.filter(r => r.enabled && (!channel || r.channels?.includes(channel)) && promptMatches(r, text))
}

/** A profile as target builders see it */
export interface VerificationProfile {
    type: string
    id?: string
    options?: Record<string, any>
}

/**
 * Implemented by a connection's profile provider, which registers it for its profile type: where
 * its prompts come from and the vault key of its own authenticator secret
 */
export interface VerificationTargetProvider {
    /** `user`: the one the login went with, which can differ from the profile's */
    getVerificationTarget (profile: VerificationProfile, user?: string|null): VerificationTarget
}

const targetProviders = new Map<string, VerificationTargetProvider>()

/** Sets how {@link targetForProfile} describes profiles of `type`; a profile provider calls this once. */
export function registerVerificationTargetProvider (type: string, provider: VerificationTargetProvider): void {
    targetProviders.set(type, provider)
}

/** The fields any profile has; a `VerificationTargetProvider` adds its type's own */
export function baseVerificationTarget (profile: VerificationProfile, user?: string|null): VerificationTarget {
    const options = profile.options ?? {}
    const port = typeof options.port === 'number' ? options.port : null
    return {
        type: profile.type,
        profileId: profile.id ?? null,
        host: typeof options.host === 'string' ? options.host : null,
        port: port ?? DEFAULT_PORTS[profile.type] ?? null,
        user: user ?? (typeof options.user === 'string' ? options.user : null),
        connectionKey: null,
    }
}

/** The fields of a profile a rule matches against, from its type's provider when it registered one */
export function targetForProfile (profile: VerificationProfile, user?: string|null): VerificationTarget {
    return targetProviders.get(profile.type)?.getVerificationTarget(profile, user) ?? baseVerificationTarget(profile, user)
}

/**
 * The rules of one session or one login: each fires at most once, and only within its window
 * from `startedAt`, so a wrong answer can't loop.
 */
export class VerificationSession {
    private fired = new Set<string>()

    constructor (
        private rules: () => SecondaryVerificationRule[],
        readonly startedAt: number,
        private now: () => number = Date.now,
    ) { }

    /** The first rule that may answer `prompt` now */
    find (prompt: string, channel: VerificationChannel, target: VerificationTarget): SecondaryVerificationRule|null {
        const elapsed = this.now() - this.startedAt
        for (const rule of this.rules()) {
            if (
                rule.enabled &&
                !this.fired.has(rule.id) &&
                rule.channels?.includes(channel) &&
                elapsed >= 0 && elapsed <= windowMs(rule) &&
                ruleMatchesTarget(rule, target) &&
                promptMatches(rule, prompt)
            ) {
                return rule
            }
        }
        return null
    }

    /** Uses the rule up: {@link find} will not return it again for this session. */
    markFired (rule: SecondaryVerificationRule): void {
        this.fired.add(rule.id)
    }

    /** Whether {@link markFired} was called for the rule. */
    hasFired (rule: SecondaryVerificationRule): boolean {
        return this.fired.has(rule.id)
    }
}
