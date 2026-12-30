#!/usr/bin/env bun
// Publishes the tabby-* packages (their typings, see build-typings.ts) for third-party plugin authors
import * as vars from './vars.ts'
import log from 'npmlog'
import { execSync } from 'node:child_process'

const version = vars.getVersion()
execSync('bun scripts/build-typings.ts', { stdio: 'inherit' })

vars.allPackages.forEach(plugin => {
    log.info('bump', plugin)
    const cwd = `plugins/${plugin}`
    execSync('npm --no-git-tag-version version ' + version, { cwd, stdio: 'inherit' })
    execSync('npm publish --tag latest', { cwd, stdio: 'inherit' })
})
