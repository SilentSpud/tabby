#!/usr/bin/env node
// Merges locale/app.pot into every locale/<lang>.po with gettext's msgmerge:
// new strings are added untranslated, strings that left the template are kept
// as obsolete `#~` entries. Run `bun run i18n:extract` first.
//
//   bun run i18n:update            all languages
//   bun run i18n:update de-DE fr-FR   only these
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const localeDir = path.resolve(import.meta.dirname, '..', 'locale')
const pot = path.join(localeDir, 'app.pot')
// en-US is the source language: its catalogue only holds English text for
// `id.*` keys and is not merged
const SKIP = new Set(['en-US'])

function has (command) {
    return spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0
}

if (!has('msgmerge')) {
    console.error([
        'msgmerge was not found: i18n:update needs GNU gettext.',
        '  Debian/Ubuntu: sudo apt install gettext',
        '  Fedora:        sudo dnf install gettext',
        '  Arch:          sudo pacman -S gettext',
        '  macOS:         brew install gettext',
        '  Windows:       winget install mlocati.GetText (or use MSYS2 / WSL)',
        'Alternatively, edit locale/<lang>.po by hand; see docs/TRANSLATING.md.',
    ].join('\n'))
    process.exit(1)
}

if (!fs.existsSync(pot)) {
    console.error(`${pot} does not exist; run \`bun run i18n:extract\` first.`)
    process.exit(1)
}

const requested = process.argv.slice(2)
const languages = (requested.length ? requested : fs.readdirSync(localeDir)
    .filter(f => f.endsWith('.po'))
    .map(f => f.slice(0, -3))
    .filter(lang => !SKIP.has(lang)))
    .sort()

const withStats = has('msgfmt')
let failed = false
for (const lang of languages) {
    const po = path.join(localeDir, `${lang}.po`)
    if (!fs.existsSync(po)) {
        console.error(`${lang}: ${po} does not exist`)
        failed = true
        continue
    }
    // No fuzzy matching: a guessed translation would be shown as if it were right
    const merge = spawnSync('msgmerge', [
        '--quiet', '--update', '--backup=none', '--no-fuzzy-matching', '--no-wrap', po, pot,
    ], { stdio: ['ignore', 'inherit', 'inherit'] })
    if (merge.status !== 0) {
        console.error(`${lang}: msgmerge failed`)
        failed = true
        continue
    }
    if (withStats) {
        const stats = spawnSync('msgfmt', ['--statistics', '-o', os.devNull, po], { encoding: 'utf8' })
        console.log(`${lang}: ${(stats.stderr || stats.stdout).trim()}`)
    } else {
        console.log(`${lang}: merged`)
    }
}
process.exit(failed ? 1 : 0)
