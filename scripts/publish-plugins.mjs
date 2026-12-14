#!/usr/bin/env node
// Publishes the tabby-* packages (their typings, see build-typings.mjs) for third-party plugin authors
import * as vars from './vars.mjs'
import log from 'npmlog'
import { execSync } from 'node:child_process'

const version = vars.getVersion()
execSync('node scripts/build-typings.mjs', { stdio: 'inherit' })

vars.allPackages.forEach(plugin => {
    log.info('bump', plugin)
    const cwd = `plugins/${plugin}`
    execSync('npm --no-git-tag-version version ' + version, { cwd, stdio: 'inherit' })
    execSync('npm publish --tag latest', { cwd, stdio: 'inherit' })
})
