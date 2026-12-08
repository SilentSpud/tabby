/**
 * Minimal gettext `.po` parser for `locale/*.po`: what po-gettext-loader did
 * at build time under webpack. Returns `msgid -> msgstr` for entries without
 * a `msgctxt`; entries with a context are keyed `context\u0004msgid`. Empty
 * translations fall back to the msgid, as `flattenMessageFormatTranslation`
 * did.
 */
export function parsePo (source: string): Record<string, string> {
    const result: Record<string, string> = {}
    let ctxt: string | null = null
    let id: string | null = null
    let str: string | null = null
    let current: 'ctxt' | 'id' | 'id_plural' | 'str' | null = null

    const flush = () => {
        if (id !== null && id !== '') {
            const key = ctxt !== null ? `${ctxt}\u0004${id}` : id
            result[key] = str || id
        }
        ctxt = id = str = null
        current = null
    }

    for (const rawLine of source.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) {
            flush()
            continue
        }
        if (line.startsWith('#')) {
            continue
        }
        const keyword = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[(\d+)\])?)\s+(".*")$/.exec(line)
        if (keyword) {
            const [, kw, pluralIndex, literal] = keyword
            const value = unquote(literal)
            if (kw === 'msgctxt') {
                if (id !== null) {
                    flush()
                }
                ctxt = value
                current = 'ctxt'
            } else if (kw === 'msgid') {
                if (id !== null) {
                    flush()
                }
                id = value
                current = 'id'
            } else if (kw === 'msgid_plural') {
                current = 'id_plural'
            } else {
                // msgstr or msgstr[n]: keep the first form only
                if (pluralIndex === undefined || pluralIndex === '0') {
                    str = value
                    current = 'str'
                } else {
                    current = null
                }
            }
            continue
        }
        if (line.startsWith('"')) {
            const value = unquote(line)
            if (current === 'ctxt') {
                ctxt += value
            } else if (current === 'id') {
                id += value
            } else if (current === 'str') {
                str += value
            }
        }
    }
    flush()
    return result
}

function unquote (literal: string): string {
    return literal.slice(1, -1).replace(/\\(["\\ntr])/g, (_, c: string) => {
        switch (c) {
            case 'n': return '\n'
            case 't': return '\t'
            case 'r': return '\r'
            default: return c
        }
    })
}
