#!/usr/bin/env bun
// Runs a tool from the repository's node_modules/.bin (see setup.ts).
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const webapp = resolve(import.meta.dirname, '..')
const [tool, ...args] = process.argv.slice(2)
const result = spawnSync(join(webapp, '../../node_modules/.bin', tool), args, { cwd: webapp, stdio: 'inherit' })
process.exit(result.status ?? 1)
