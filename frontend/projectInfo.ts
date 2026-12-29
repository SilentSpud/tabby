import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Version and author shown for the built-in plugins: the app's, not each package.json's.
 * Release CI's `scripts/version.mjs --from-git` rewrites Cargo.toml before `tauri build` runs this.
 */
export function projectInfo (): { version: string, author: string } {
    const cargo = readFileSync(path.join(repoRoot, 'Cargo.toml'), 'utf8')
    const version = /\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1]
    const author = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).author
    if (!version || typeof author !== 'string') {
        throw new Error('No [workspace.package] version in Cargo.toml or author in package.json')
    }
    return { version, author }
}
