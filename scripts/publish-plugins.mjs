#!/usr/bin/env node
// Publishes the tabby-* packages (their typings, see build-typings.mjs) for third-party plugin authors
import sh from 'shelljs'
import * as vars from './vars.mjs'
import log from 'npmlog'
import { execSync } from 'node:child_process'

const version = vars.getVersion()
execSync('node scripts/build-typings.mjs', { stdio: 'inherit' })

vars.allPackages.forEach(plugin => {
    log.info('bump', plugin)
    sh.cd(`plugins/${plugin}`)
    sh.exec('npm --no-git-tag-version version ' + version, { fatal: true })
    execSync('npm publish --tag latest', { stdio: 'inherit' })
    sh.cd('../..')
})
