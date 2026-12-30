#!/usr/bin/env bun
// Extracts the translatable strings of the tabby-* sources into
// locale/en-US.json, the source catalogue every other locale/<lang>.json is
// checked against (`bun run i18n:update`).
//
// A string is extracted when it is the first argument of `t('…')`, `_('…')`,
// `instant('…')` or `<anything>.instant('…')` (`translate.instant`,
// `injector.get(TranslateService).instant`), and is a string literal, a
// template literal without `${}`, or a `+` concatenation of those. Strings
// passed through a variable are not seen: mark them with `_('…')` where they
// are defined. Tests (`*.test.ts(x)`) are skipped.
//
// The value of a key is its English text: the key itself, except for `id.*`
// keys, whose English text is kept from the existing en-US.json (add it by
// hand when you add such a key).
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'locale', 'en-US.json')
const FUNCTIONS = new Set(['t', '_', 'instant'])

/** Code-point order, so the file does not depend on the machine's locale */
export const compareKeys = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

function isTranslateCall (call: ts.CallExpression): boolean {
    const callee = call.expression
    if (ts.isIdentifier(callee)) {
        return FUNCTIONS.has(callee.text)
    }
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'instant'
}

function literalText (node: ts.Expression): string | null {
    while (ts.isParenthesizedExpression(node)) {
        node = node.expression
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return node.text
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const left = literalText(node.left)
        const right = literalText(node.right)
        return left === null || right === null ? null : left + right
    }
    return null
}

/** `key -> ['file:line', …]` for every translatable string in the sources */
export function extract (): Map<string, string[]> {
    const found = new Map<string, string[]>()
    const files = fs.globSync('plugins/tabby-*/src/**/*.{ts,tsx}', { cwd: root })
        .filter(file => !/\.test\.tsx?$/.test(file))
        .sort()
    for (const file of files) {
        const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true,
            file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
        const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node) && node.arguments.length && isTranslateCall(node)) {
                const text = literalText(node.arguments[0])
                if (text) {
                    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
                    const refs = found.get(text) ?? []
                    refs.push(`${file.split(path.sep).join('/')}:${line}`)
                    found.set(text, refs)
                }
            }
            ts.forEachChild(node, visit)
        }
        visit(source)
    }
    return found
}

if (import.meta.main) {
    const previous: Record<string, string> = fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : {}
    const found = extract()
    const catalogue: Record<string, string> = {}
    let missingEnglish = 0
    for (const key of [...found.keys()].sort(compareKeys)) {
        if (key.startsWith('id.')) {
            if (typeof previous[key] === 'string' && previous[key]) {
                catalogue[key] = previous[key]
            } else {
                console.warn(`${key} (${found.get(key)![0]}) has no English text: add it to locale/en-US.json`)
                catalogue[key] = key
                missingEnglish++
            }
        } else {
            catalogue[key] = key
        }
    }
    fs.writeFileSync(output, JSON.stringify(catalogue, null, 2) + '\n')

    const added = Object.keys(catalogue).filter(k => !(k in previous))
    const removed = Object.keys(previous).filter(k => !(k in catalogue))
    console.log(`locale/en-US.json: ${Object.keys(catalogue).length} strings (${added.length} new, ${removed.length} gone) from ${new Set([...found.values()].flat().map(r => r.replace(/:\d+$/, ''))).size} files`)
    for (const key of added) {
        console.log(`  + ${key}`)
    }
    for (const key of removed) {
        console.log(`  - ${key}`)
    }
    if (missingEnglish) {
        process.exitCode = 1
    }
}
