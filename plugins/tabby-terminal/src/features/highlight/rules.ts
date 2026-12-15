import { _ } from 'tabby-core'

/** A keyword highlighting rule, as stored in `highlighting.yaml` (see `HighlightRulesService`) */
export interface HighlightRule {
    pattern: string
    /** Treat `pattern` as a regular expression instead of plain text */
    regex?: boolean
    caseSensitive?: boolean
    /** `#rrggbb`, or empty to keep the text's own colour */
    foreground?: string|null
    background?: string|null
    /** Missing means enabled */
    enabled?: boolean
    /** Profile IDs the rule applies to; empty or missing means every profile */
    profiles?: string[]
}

export interface HighlightConfig {
    enabled: boolean
    /** Also highlight full-screen apps (less, vim, htop) */
    alternateScreen: boolean
    rules: HighlightRule[]
}

export interface CompiledRule {
    /** Index into the configured rule list; lower wins where matches overlap */
    index: number
    regex: RegExp
    foreground?: string
    background?: string
}

export interface MatchSpan {
    rule: CompiledRule
    start: number
    end: number
}

/** xterm decorations take only `#rrggbb`; the colour picker also gives `#rgb` and alpha */
export function normalizeColor (color?: string|null): string|undefined {
    const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color ?? '')
    if (!m) {
        return undefined
    }
    const hex = m[1].length <= 4 ? [...m[1].slice(0, 3)].map(c => c + c).join('') : m[1].slice(0, 6)
    return `#${hex.toLowerCase()}`
}

/** At most this many repetitions of a group that itself repeats (polynomial, not exponential) */
const MAX_OUTER_REPEAT_OF_REPEATING = 4

function escapeRegex (text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface GroupFrame {
    /** Contains a quantifier allowing more than one repetition */
    repeats: boolean
    /** Contains an unbounded quantifier (`*`, `+`, `{n,}`) */
    unbounded: boolean
    alternatives: string[]
    current: string
    /** The current alternative is a plain literal */
    literal: boolean
    allLiteral: boolean
}

type Atom = { kind: 'char' } | { kind: 'group', frame: GroupFrame }

/**
 * Rejects regex syntax that can backtrack exponentially, so a rule can't freeze the
 * terminal: backreferences, a repeated group that repeats inside (`(a+)+`), and a
 * repeated alternation whose branches can match the same text (`(a|aa)*`).
 * Returns the problem, or null when the pattern is acceptable.
 */
export function checkRegexSafety (source: string): string|null {
    const stack: GroupFrame[] = []
    const newFrame = (): GroupFrame => ({ repeats: false, unbounded: false, alternatives: [], current: '', literal: true, allLiteral: true })
    let frame = newFrame()
    let last: Atom|null = null
    let i = 0

    const quantifierAt = (pos: number): { min: number, max: number, length: number }|null => {
        const c = source[pos]
        if (c === '*') {
            return { min: 0, max: Infinity, length: 1 }
        }
        if (c === '+') {
            return { min: 1, max: Infinity, length: 1 }
        }
        if (c === '?') {
            return { min: 0, max: 1, length: 1 }
        }
        if (c === '{') {
            const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(pos))
            if (m) {
                const min = parseInt(m[1])
                const max = m[2] === undefined ? min : m[3] === '' ? Infinity : parseInt(m[3])
                return { min, max, length: m[0].length }
            }
        }
        return null
    }

    const nonLiteral = () => {
        frame.literal = false
    }

    while (i < source.length) {
        const c = source[i]
        if (c === '\\') {
            const next = source[i + 1] ?? ''
            if (/[1-9]/.test(next) || next === 'k') {
                return _('Backreferences are not allowed')
            }
            if (/[dDwWsSbBpPuxc0]/.test(next)) {
                nonLiteral()
            } else {
                frame.current += next
            }
            i += 2
            last = { kind: 'char' }
        } else if (c === '[') {
            let j = i + 1
            if (source[j] === '^') {
                j++
            }
            if (source[j] === ']') {
                j++
            }
            while (j < source.length && source[j] !== ']') {
                j += source[j] === '\\' ? 2 : 1
            }
            i = j + 1
            nonLiteral()
            last = { kind: 'char' }
        } else if (c === '(') {
            stack.push(frame)
            frame = newFrame()
            const m = /^\(\?(:|=|!|<=|<!|<[A-Za-z_$][\w$]*>)?/.exec(source.slice(i))
            i += m ? m[0].length : 1
            last = null
        } else if (c === ')') {
            const inner = frame
            inner.alternatives.push(inner.current)
            inner.allLiteral &&= inner.literal
            frame = stack.pop() ?? newFrame()
            frame.repeats ||= inner.repeats
            frame.unbounded ||= inner.unbounded
            nonLiteral()
            i++
            last = { kind: 'group', frame: inner }
        } else if (c === '|') {
            frame.alternatives.push(frame.current)
            frame.allLiteral &&= frame.literal
            frame.current = ''
            frame.literal = true
            i++
            last = null
        } else {
            const q = quantifierAt(i)
            if (q) {
                i += q.length
                if (source[i] === '?') {
                    i++
                }
                nonLiteral()
                if (last?.kind === 'group' && q.max > 1) {
                    const inner = last.frame
                    if (inner.repeats && (q.max > MAX_OUTER_REPEAT_OF_REPEATING || inner.unbounded && q.max === Infinity)) {
                        return _('Nested repetition like (a+)+ is not allowed')
                    }
                    if (inner.alternatives.length > 1 && !literalAlternativesAreDistinct(inner)) {
                        return _('A repeated group with alternatives must list distinct words, like (?:foo|bar)+; use a character class like [ab]+ instead')
                    }
                }
                if (q.max > 1) {
                    frame.repeats = true
                }
                if (q.max === Infinity) {
                    frame.unbounded = true
                }
                last = null
            } else {
                if (c === '.' || c === '^' || c === '$') {
                    nonLiteral()
                } else {
                    frame.current += c
                }
                i++
                last = { kind: 'char' }
            }
        }
    }
    return null
}

/** Plain words where none is a prefix of another, so each repetition has one way to match */
function literalAlternativesAreDistinct (frame: GroupFrame): boolean {
    if (!frame.allLiteral) {
        return false
    }
    const words = frame.alternatives.map(w => w.toLowerCase())
    return words.every((a, i) => a.length > 0 && words.every((b, j) => i === j || !b.startsWith(a)))
}

/** Builds the RegExp for a rule, or the reason it can't be used */
export function compileRule (rule: HighlightRule): RegExp|string {
    if (!rule.pattern) {
        return _('Empty pattern')
    }
    const source = rule.regex ? rule.pattern : escapeRegex(rule.pattern)
    if (rule.regex) {
        const problem = checkRegexSafety(source)
        if (problem) {
            return problem
        }
    }
    try {
        return new RegExp(source, rule.caseSensitive ? 'g' : 'gi')
    } catch (e: any) {
        return e.message ?? String(e)
    }
}

/** The enabled, valid rules that apply to a profile, in priority order */
export function compileRules (rules: HighlightRule[], profileId?: string): CompiledRule[] {
    const result: CompiledRule[] = []
    rules.forEach((rule, index) => {
        if (rule.enabled === false) {
            return
        }
        if (rule.profiles?.length && (!profileId || !rule.profiles.includes(profileId))) {
            return
        }
        const foreground = normalizeColor(rule.foreground)
        const background = normalizeColor(rule.background)
        if (!foreground && !background) {
            return
        }
        const regex = compileRule(rule)
        if (typeof regex === 'string') {
            return
        }
        result.push({ index, regex, foreground, background })
    })
    return result
}

/**
 * Runs one rule over a line. `deadline` is a `performance.now()` value past which
 * the scan stops early and returns null, marking the rule as too slow.
 */
export function matchRule (rule: CompiledRule, text: string, out: MatchSpan[], deadline = Infinity): boolean {
    const regex = rule.regex
    regex.lastIndex = 0
    let m: RegExpExecArray|null
    while ((m = regex.exec(text))) {
        if (m[0].length === 0) {
            regex.lastIndex++
        } else {
            out.push({ rule, start: m.index, end: m.index + m[0].length })
        }
        if (performance.now() > deadline) {
            return false
        }
    }
    return true
}
