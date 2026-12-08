#!/usr/bin/env node
// API docs (typedoc) of the main plugin-facing packages into docs/api
import sh from 'shelljs'
import * as vars from './vars.mjs'
import log from 'npmlog'

vars.packagesWithDocs.forEach(([dest, src]) => {
    log.info('docs', src)
    sh.exec(`bunx typedoc --out docs/api/${dest} --tsconfig ${src}/tsconfig.json --excludePrivate --excludeExternals ${src}/src/index.ts`, { fatal: true })
})
