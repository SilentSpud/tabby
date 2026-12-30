#!/usr/bin/env bun
// Brings every locale/<lang>.json in line with the source catalogue
// locale/en-US.json (run `bun run i18n:extract` first): removes keys that are
// no longer in it and empty values, sorts the keys, and reports how much of
// each language is translated. It never adds anything: a string without a
// translation is simply absent and shows in English.
//
//   bun run i18n:update                  all languages
//   bun run i18n:update de-DE fr-FR      only these
//   bun run i18n:update --dry-run        report only, change nothing
import fs from 'node:fs'
import path from 'node:path'
import { compareKeys } from './i18n-extract.ts'

const localeDir = path.resolve(import.meta.dirname, '..', 'locale')
const SOURCE = 'en-US'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const requested = args.filter(a => !a.startsWith('--'))

const sourceFile = path.join(localeDir, `${SOURCE}.json`)
if (!fs.existsSync(sourceFile)) {
    console.error(`${sourceFile} does not exist; run \`bun run i18n:extract\` first.`)
    process.exit(1)
}
const source: Record<string, string> = JSON.parse(fs.readFileSync(sourceFile, 'utf8'))
const total = Object.keys(source).length

const languages = (requested.length ? requested : fs.readdirSync(localeDir)
    .filter(f => f.endsWith('.json'))
    .map(f => f.slice(0, -'.json'.length))
    .filter(lang => lang !== SOURCE))
    .sort()

let failed = false
for (const lang of languages) {
    const file = path.join(localeDir, `${lang}.json`)
    if (!fs.existsSync(file)) {
        console.error(`${lang}: ${file} does not exist`)
        failed = true
        continue
    }
    let table: Record<string, unknown>
    try {
        table = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
        console.error(`${lang}: ${error.message}`)
        failed = true
        continue
    }
    const kept: Record<string, string> = {}
    const obsolete: string[] = []
    const invalid: string[] = []
    for (const key of Object.keys(table).sort(compareKeys)) {
        const value = table[key]
        if (!(key in source)) {
            obsolete.push(key)
        } else if (typeof value !== 'string' || !value) {
            invalid.push(key)
        } else {
            kept[key] = value
        }
    }
    const translated = Object.keys(kept).length
    const percent = total ? Math.floor(translated / total * 1000) / 10 : 100
    const removed = obsolete.length + invalid.length
    console.log(`${lang}: ${translated}/${total} translated (${percent}%), ${total - translated} missing, ${obsolete.length} obsolete${invalid.length ? `, ${invalid.length} empty` : ''}${removed ? (dryRun ? ' (not removed: --dry-run)' : ' (removed)') : ''}`)
    if (!dryRun) {
        const text = JSON.stringify(kept, null, 2) + '\n'
        if (text !== fs.readFileSync(file, 'utf8')) {
            fs.writeFileSync(file, text)
        }
    }
}
process.exit(failed ? 1 : 0)
