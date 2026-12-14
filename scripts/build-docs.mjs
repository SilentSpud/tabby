#!/usr/bin/env node
// API docs (typedoc) of the main plugin-facing packages into docs/api. The packages import each other
// through their typings, so `bun run build:typings` has to run first.
import { spawnSync } from 'node:child_process'
import * as vars from './vars.mjs'
import log from 'npmlog'

vars.packagesWithDocs.forEach(([dest, src]) => {
    log.info('docs', src)
    // Stop on a failed run, or typedoc's errors would leave a section out
    const { status: code } = spawnSync('bunx', [
        'typedoc', '--out', `docs/api/${dest}`, '--tsconfig', `plugins/${src}/tsconfig.json`,
        '--excludePrivate', '--excludeExternals', `plugins/${src}/src/index.ts`,
    ], { stdio: 'inherit', shell: process.platform === 'win32' })
    if (code !== 0) {
        log.error('docs', `typedoc failed for ${src}`)
        process.exit(code ?? 1)
    }
})
