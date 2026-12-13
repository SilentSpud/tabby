#!/usr/bin/env node
// API docs (typedoc) of the main plugin-facing packages into docs/api. The packages import each other
// through their typings, so `bun run build:typings` has to run first.
import sh from 'shelljs'
import * as vars from './vars.mjs'
import log from 'npmlog'

vars.packagesWithDocs.forEach(([dest, src]) => {
    log.info('docs', src)
    // shelljs's exec doesn't stop on a failed command, so typedoc's errors would leave a section out
    const { code } = sh.exec(`bunx typedoc --out docs/api/${dest} --tsconfig plugins/${src}/tsconfig.json --excludePrivate --excludeExternals plugins/${src}/src/index.ts`)
    if (code !== 0) {
        log.error('docs', `typedoc failed for ${src}`)
        process.exit(code)
    }
})
