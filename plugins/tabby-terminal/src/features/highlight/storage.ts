import * as yaml from 'js-yaml'
import { _, serializeConfig } from 'tabby-core'
import { AnyHighlightRule, HighlightRule, TABLE_CONDITION_OPS, TableCondition, TableHighlightRule, normalizeColor } from './rules'

/** In the config directory, beside config.yaml */
export const HIGHLIGHT_RULES_FILE = 'highlighting.yaml'
export const HIGHLIGHT_RULES_VERSION = 1

/** A problem with one rule or the whole document; `message` is a translation key */
export interface RuleProblem {
    message: string
    params?: Record<string, string|number>
}

/** A problem in the UI's language; a nested problem (a condition's) is passed as `params.problem` */
export function translateProblem (problem: RuleProblem, instant: (key: string, params?: Record<string, string|number>) => string): string {
    const params = { ...problem.params }
    if (typeof params.problem === 'string') {
        params.problem = instant(params.problem, params)
    }
    return instant(problem.message, params)
}

export class RulesDocumentError extends Error {
    constructor (public problem: RuleProblem) {
        super(problem.message)
        this.name = 'RulesDocumentError'
    }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

function optionalBoolean (raw: Record<string, unknown>, key: string): boolean|undefined|RuleProblem {
    const value = raw[key]
    if (value === undefined || value === null) {
        return undefined
    }
    return typeof value === 'boolean' ? value : { message: _('"{field}" must be true or false'), params: { field: key } }
}

function optionalColor (raw: Record<string, unknown>, key: string): string|null|undefined|RuleProblem {
    const value = raw[key]
    if (value === undefined || value === null || value === '') {
        return value === undefined ? undefined : null
    }
    return typeof value === 'string' && normalizeColor(value) ? value : { message: _('"{field}" must be a color like #ff0000'), params: { field: key } }
}

export const isRuleProblem = (value: unknown): value is RuleProblem => isObject(value) && typeof value.message === 'string' && !('pattern' in value) && !('type' in value)
const isProblem = isRuleProblem

/** Fields every rule type shares */
function validateCommon (raw: Record<string, unknown>, rule: Record<string, unknown>): RuleProblem|null {
    const enabled = optionalBoolean(raw, 'enabled')
    if (isProblem(enabled)) {
        return enabled
    }
    if (enabled !== undefined) {
        rule.enabled = enabled
    }
    if (raw.profiles !== undefined && raw.profiles !== null) {
        if (!Array.isArray(raw.profiles) || raw.profiles.some(p => typeof p !== 'string')) {
            return { message: _('"profiles" must be a list of profile IDs') }
        }
        if (raw.profiles.length) {
            rule.profiles = [...raw.profiles]
        }
    }
    return null
}

function validateTextRule (raw: Record<string, unknown>): HighlightRule|RuleProblem {
    if (typeof raw.pattern !== 'string') {
        return { message: _('"pattern" must be text') }
    }
    const rule: Record<string, unknown> = { pattern: raw.pattern }
    for (const key of ['regex', 'caseSensitive']) {
        const value = optionalBoolean(raw, key)
        if (isProblem(value)) {
            return value
        }
        if (value !== undefined) {
            rule[key] = value
        }
    }
    for (const key of ['foreground', 'background']) {
        const value = optionalColor(raw, key)
        if (isProblem(value)) {
            return value
        }
        if (value !== undefined) {
            rule[key] = value
        }
    }
    return validateCommon(raw, rule) ?? rule as unknown as HighlightRule
}

function optionalNumber (raw: Record<string, unknown>, key: string): number|undefined|RuleProblem {
    const value = raw[key]
    if (value === undefined || value === null) {
        return undefined
    }
    return typeof value === 'number' && Number.isFinite(value) ? value : { message: _('"{field}" must be a number'), params: { field: key } }
}

function validateCondition (raw: unknown, index: number): TableCondition|RuleProblem {
    const where = (problem: RuleProblem): RuleProblem => ({
        message: _('Condition {index}: {problem}'),
        params: { index, problem: problem.message, ...problem.params },
    })
    if (!isObject(raw)) {
        return where({ message: _('A condition must be a mapping of fields') })
    }
    if (!TABLE_CONDITION_OPS.includes(raw.op as any)) {
        return where({ message: _('"op" must be one of {ops}'), params: { ops: TABLE_CONDITION_OPS.join(', ') } })
    }
    const condition: Record<string, unknown> = { op: raw.op }
    if (raw.op === 'regex') {
        if (typeof raw.pattern !== 'string') {
            return where({ message: _('"pattern" must be text') })
        }
        condition.pattern = raw.pattern
        const caseSensitive = optionalBoolean(raw, 'caseSensitive')
        if (isProblem(caseSensitive)) {
            return where(caseSensitive)
        }
        if (caseSensitive !== undefined) {
            condition.caseSensitive = caseSensitive
        }
    } else {
        for (const key of raw.op === 'between' ? ['value', 'max'] : ['value']) {
            const value = optionalNumber(raw, key)
            if (value === undefined) {
                return where({ message: _('"{field}" must be a number'), params: { field: key } })
            }
            if (isProblem(value)) {
                return where(value)
            }
            condition[key] = value
        }
    }
    for (const key of ['foreground', 'background']) {
        const value = optionalColor(raw, key)
        if (isProblem(value)) {
            return where(value)
        }
        if (value !== undefined) {
            condition[key] = value
        }
    }
    return condition as unknown as TableCondition
}

function validateTableRule (raw: Record<string, unknown>): TableHighlightRule|RuleProblem {
    if (typeof raw.column !== 'string') {
        return { message: _('"column" must be text') }
    }
    if (!Array.isArray(raw.conditions)) {
        return { message: _('"conditions" must be a list') }
    }
    const rule: Record<string, unknown> = { type: 'table', column: raw.column }
    const caseSensitive = optionalBoolean(raw, 'caseSensitive')
    if (isProblem(caseSensitive)) {
        return caseSensitive
    }
    if (caseSensitive !== undefined) {
        rule.caseSensitive = caseSensitive
    }
    const conditions: TableCondition[] = []
    for (const [i, c] of raw.conditions.entries()) {
        const condition = validateCondition(c, i + 1)
        if (isProblem(condition)) {
            return condition
        }
        conditions.push(condition)
    }
    rule.conditions = conditions
    return validateCommon(raw, rule) ?? rule as unknown as TableHighlightRule
}

/** Checks one rule from a file and returns a clean copy, or what is wrong with it */
export function validateRule (raw: unknown): AnyHighlightRule|RuleProblem {
    if (!isObject(raw)) {
        return { message: _('A rule must be a mapping of fields') }
    }
    const type = raw.type ?? 'text'
    if (type === 'text') {
        return validateTextRule(raw)
    }
    if (type === 'table') {
        return validateTableRule(raw)
    }
    return { message: _('Unknown rule type "{type}"'), params: { type: typeof type === 'string' ? type : JSON.stringify(type) } }
}

export interface ParsedRules {
    rules: AnyHighlightRule[]
    /** Rules that were skipped, by their position in the file (1-based), with their original content */
    problems: (RuleProblem & { index: number, raw: unknown })[]
}

/**
 * Reads a rules file: YAML or JSON, either `{ rules: [...] }` or a bare list. Throws a
 * {@link RulesDocumentError} when the document as a whole is unusable; invalid rules are skipped.
 */
export function parseRulesDocument (text: string): ParsedRules {
    let doc: unknown
    try {
        doc = yaml.load(text)
    } catch (e: any) {
        throw new RulesDocumentError({ message: _('Not valid YAML or JSON: {error}'), params: { error: e?.reason ?? e?.message ?? String(e) } })
    }
    if (doc === undefined || doc === null) {
        return { rules: [], problems: [] }
    }
    let list: unknown = doc
    if (isObject(doc)) {
        if (typeof doc.version === 'number' && doc.version > HIGHLIGHT_RULES_VERSION) {
            throw new RulesDocumentError({ message: _('Made by a newer version of Tabby (format {version})'), params: { version: doc.version } })
        }
        list = doc.rules ?? []
    }
    if (!Array.isArray(list)) {
        throw new RulesDocumentError({ message: _('Expected a list of rules, or a mapping with a "rules" list') })
    }
    const result: ParsedRules = { rules: [], problems: [] }
    list.forEach((raw, i) => {
        const rule = validateRule(raw)
        if (isProblem(rule)) {
            result.problems.push({ ...rule, index: i + 1, raw })
        } else {
            result.rules.push(rule)
        }
    })
    return result
}

/** The file's content: the same format is used for export, so an export can replace the file */
export function serializeRules (rules: AnyHighlightRule[], unparsed: unknown[] = []): string {
    const header = '# Tabby highlighting rules. Import them in Settings > Highlighting, or copy this file to Tabby\'s config folder.\n'
    return header + serializeConfig({ version: HIGHLIGHT_RULES_VERSION, rules: JSON.parse(JSON.stringify([...rules, ...unparsed])) })
}

/** What makes two rules the same for import, ignoring colours, profiles and whether it is on */
export function ruleIdentity (rule: AnyHighlightRule): string {
    if (rule.type === 'table') {
        const conditions = rule.conditions.map(c => [c.op, c.pattern ?? null, !!c.caseSensitive, c.value ?? null, c.max ?? null])
        return JSON.stringify(['table', rule.column, !!rule.caseSensitive, conditions])
    }
    return JSON.stringify(['text', rule.pattern, !!rule.regex, !!rule.caseSensitive])
}

export interface MergeResult {
    rules: AnyHighlightRule[]
    added: AnyHighlightRule[]
    /** Incoming rules that matched an existing one: skipped, or put in its place with `replace` */
    duplicates: AnyHighlightRule[]
}

/**
 * Appends the incoming rules that aren't already there. `skip` and `replace` compare by
 * {@link ruleIdentity}, and `replace` puts a duplicate in place of the existing rule;
 * `exact` only drops rules identical in every field.
 */
export function mergeRules (existing: AnyHighlightRule[], incoming: AnyHighlightRule[], mode: 'skip'|'replace'|'exact' = 'skip'): MergeResult {
    const key = mode === 'exact' ? (r: AnyHighlightRule) => JSON.stringify(r) : ruleIdentity
    const positions = new Map<string, number>()
    existing.forEach((rule, i) => positions.set(key(rule), i))
    const result: MergeResult = { rules: [...existing], added: [], duplicates: [] }
    for (const rule of incoming) {
        const k = key(rule)
        const at = positions.get(k)
        if (at === undefined) {
            positions.set(k, result.rules.length)
            result.rules.push(rule)
            result.added.push(rule)
        } else {
            result.duplicates.push(rule)
            if (mode === 'replace') {
                result.rules[at] = rule
            }
        }
    }
    return result
}

/** `dir` joined with a file name, with the separator `dir` already uses */
export function joinConfigPath (dir: string, name: string): string {
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
    return dir.endsWith(sep) ? dir + name : dir + sep + name
}
