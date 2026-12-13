import * as yaml from 'js-yaml'

/*
 * js-yaml 4.3 (ours) resolves a scalar as an int or float only when its value is finite and has
 * no `_` separators, so it writes strings such as the hex vault salt `5631e17759586923` or
 * `1_000` unquoted. js-yaml 4.1 (upstream Tabby, older builds of this fork) and other YAML 1.1
 * readers take those as numbers: the salt reads back as Infinity, and a config sync round trip
 * destroys the vault. The type below never loads or represents anything; it is only listed as an
 * implicit type of the dump schema, so the dumper quotes every string it matches (the dumper
 * quotes a plain scalar that any implicit type would resolve) and leaves the rest unchanged.
 */

const isHex = (c: string) => /[0-9a-fA-F]/.test(c)
const isOct = (c: string) => c >= '0' && c <= '7'
const isDec = (c: string) => c >= '0' && c <= '9'

/** Whether js-yaml 4.1 resolves `data` as `!!int` (a port of its `resolveYamlInteger`) */
export function isLegacyYamlInt (data: string): boolean {
    let index = 0
    if (!data.length) {
        return false
    }
    let ch = data[index]
    if (ch === '-' || ch === '+') {
        ch = data[++index]
    }
    if (ch === '0') {
        if (index + 1 === data.length) {
            return true
        }
        ch = data[++index]
        const digit = { b: (c: string) => c === '0' || c === '1', x: isHex, o: isOct }[ch]
        if (digit) {
            let hasDigits = false
            for (index++; index < data.length; index++) {
                ch = data[index]
                if (ch === '_') {
                    continue
                }
                if (!digit(ch)) {
                    return false
                }
                hasDigits = true
            }
            return hasDigits && ch !== '_'
        }
    }
    if (ch === '_') {
        return false
    }
    let hasDigits = false
    for (; index < data.length; index++) {
        ch = data[index]
        if (ch === '_') {
            continue
        }
        if (!isDec(ch)) {
            return false
        }
        hasDigits = true
    }
    return hasDigits && ch !== '_'
}

const LEGACY_FLOAT_PATTERN = new RegExp(
    '^(?:[-+]?(?:[0-9][0-9_]*)(?:\\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?' +
    '|\\.[0-9_]+(?:[eE][-+]?[0-9]+)?' +
    '|[-+]?\\.(?:inf|Inf|INF)' +
    '|\\.(?:nan|NaN|NAN))$',
)

/** Whether js-yaml 4.1 resolves `data` as `!!float` (its pattern, finite or not) */
export function isLegacyYamlFloat (data: string): boolean {
    return LEGACY_FLOAT_PATTERN.test(data) && !data.endsWith('_')
}

const legacyNumberGuard = new yaml.Type('tag:tabby.sh,2026:legacy-number-guard', {
    kind: 'scalar',
    resolve: (data: string|null) => data !== null && (isLegacyYamlInt(data) || isLegacyYamlFloat(data)),
})

const DUMP_SCHEMA = yaml.DEFAULT_SCHEMA.extend({ implicit: [legacyNumberGuard] })

/**
 * Dumps config (or any data headed for a config file, config sync or the settings editor) as
 * YAML that every Tabby version reads back the same: strings that older readers would take for
 * numbers are quoted. Use it instead of `yaml.dump` wherever config is written.
 */
export function serializeConfig (config: unknown, options?: Omit<yaml.DumpOptions, 'schema'>): string {
    return yaml.dump(config, { ...options, schema: DUMP_SCHEMA })
}
