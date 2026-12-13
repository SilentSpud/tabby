#!/usr/bin/env node
// Installs the repository's bun workspace, which this app builds against, when it is missing, and drops
// the `tabby` and `node_modules` links that the vendor/tabby submodule layout needed.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const webapp = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(webapp, '../..')

for (const name of ['tabby', 'node_modules']) {
    try {
        if (lstatSync(join(webapp, name)).isSymbolicLink()) {
            rmSync(join(webapp, name), { recursive: true, force: true })
        }
    } catch { /* missing */ }
}
if (!existsSync(join(root, 'node_modules/vite'))) {
    console.log(`Installing the workspace's dependencies in ${root}`)
    execFileSync('bun', ['install', '--frozen-lockfile'], { cwd: root, stdio: 'inherit' })
}
