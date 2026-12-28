#!/usr/bin/env node
// API docs (typedoc, options in typedoc.json) of the plugin-facing packages into docs/api. The packages
// import each other through their typings, so `bun run build:typings` has to run first.
// `--check [package]` reports undocumented exports without writing the site.
import { spawnSync } from 'node:child_process'
import * as vars from './vars.mjs'
import log from 'npmlog'

const checkArg = process.argv.indexOf('--check')
const check = checkArg !== -1
const only = check ? process.argv[checkArg + 1] : undefined

let failed = false
for (const [dest, src] of vars.packagesWithDocs) {
    if (only && src !== only) {
        continue
    }
    log.info('docs', src)
    const { status: code } = spawnSync('bunx', [
        'typedoc', ...check ? ['--emit', 'none'] : ['--out', `docs/api/${dest}`],
        '--tsconfig', `plugins/${src}/tsconfig.json`, `plugins/${src}/src/index.ts`,
    ], { stdio: 'inherit', shell: process.platform === 'win32' })
    if (code !== 0) {
        log.error('docs', `typedoc failed for ${src}`)
        failed = true
        // A failed run would leave a section out of the site; a check goes on to list every gap
        if (!check) {
            break
        }
    }
}
process.exitCode = failed ? 1 : 0
