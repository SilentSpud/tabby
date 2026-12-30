#!/usr/bin/env bun
// Builds the published typings of the tabby-* packages for third-party plugin authors:
// `tsc -b tsconfig.typings.json` (`bun check` can't write declarations) emits declarations into <package>/typings, then the import
// specifiers are made portable:
// - `../../tabby-x/src/...` (a type inferred across packages) becomes `tabby-x/typings/...`;
// - relative `./foo.ts` / `./foo.tsx` become `./foo.js`, which every module resolution mode
//   (bundler, node16) maps to `foo.d.ts`.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const config = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.typings.json'), 'utf8'))
const packages: string[] = (config.references as { path: string }[]).map(r => path.basename(r.path))
const plugins = path.join(root, 'plugins')

for (const pkg of packages) {
    fs.rmSync(path.join(plugins, pkg, 'typings'), { recursive: true, force: true })
}
fs.rmSync(path.join(root, 'node_modules/.cache/typings'), { recursive: true, force: true })

execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-b', 'tsconfig.typings.json'], { cwd: root, stdio: 'inherit' })

function * walk (dir: string): Generator<string> {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            yield * walk(full)
        } else if (entry.name.endsWith('.d.ts')) {
            yield full
        }
    }
}

const specifier = /((?:from|import)\s*\(?\s*)(['"])([^'"]+)\2/g
let rewritten = 0
for (const pkg of packages) {
    const typingsDir = path.join(plugins, pkg, 'typings')
    for (const file of walk(typingsDir)) {
        const source = fs.readFileSync(file, 'utf8')
        // Stylesheets aren't in the typings, and TypeScript 6 rejects imports it can't resolve
        const output = source.replace(/^import ['"][^'"]+\.css['"];?\r?\n/gm, '').replace(specifier, (match: string, prefix: string, quote: string, spec: string) => {
            if (!spec.startsWith('.')) {
                return match
            }
            // the source module this specifier pointed at
            const sourceDir = path.join(plugins, pkg, 'src', path.relative(typingsDir, path.dirname(file)))
            const base = path.resolve(sourceDir, spec).replace(/\.tsx?$/, '')
            const module = [
                ['.ts', '.js'], ['.tsx', '.js'], ['/index.ts', '/index.js'], ['/index.tsx', '/index.js'],
            ].find(([ext]) => fs.existsSync(base + ext))
            if (!module) {
                return match
            }
            const target = path.relative(plugins, base + module[1]).split(path.sep)
            let result: string
            if (target[0] !== pkg && target[0]?.startsWith('tabby-') && target[1] === 'src') {
                result = [target[0], 'typings', ...target.slice(2)].join('/')
            } else {
                result = path.relative(path.dirname(file), path.join(plugins, pkg, 'typings', ...target.slice(2))).split(path.sep).join('/')
                if (!result.startsWith('.')) {
                    result = './' + result
                }
            }
            return result === spec ? match : `${prefix}${quote}${result}${quote}`
        })
        if (output !== source) {
            fs.writeFileSync(file, output)
            rewritten++
        }
    }
}
console.log(`typings: ${packages.length} packages, ${rewritten} files with rewritten imports`)

// Compile a sample third-party plugin against the result
execFileSync('bun', ['check', '-p', 'scripts/typings-check'], { cwd: root, stdio: 'inherit' })
console.log('typings: sample plugin compiles against them')
