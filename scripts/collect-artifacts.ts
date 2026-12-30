#!/usr/bin/env bun
// Copies the bundles of one `tauri build` into an output folder under the Electron-era artifact
// names (tabby-<version>-<kind>-<arch>.<ext>), with their updater `.sig` files. CI uploads that
// folder; scripts/updater-manifest.ts reads these names.
//
//   bun scripts/collect-artifacts.ts --arch x64 [--target x86_64-pc-windows-msvc] [--out dist]
//
// --arch is the architecture name used in file names (x64, arm64, x86_64, armv7l, ...);
// --target is the Rust target triple passed to `tauri build --target`, if any.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { cargoVersion } from './version.ts'

const root = path.resolve(import.meta.dirname, '..')

/** [bundle subfolder, file name test, artifact name for (version, arch)] */
export const RULES: [string, (file: string) => boolean, (version: string, arch: string) => string][] = [
    ['deb', n => n.endsWith('.deb'), (v, a) => `tabby-${v}-linux-${a}.deb`],
    ['rpm', n => n.endsWith('.rpm'), (v, a) => `tabby-${v}-linux-${a}.rpm`],
    ['appimage', n => n.endsWith('.AppImage'), (v, a) => `tabby-${v}-linux-${a}.AppImage`],
    ['nsis', n => n.endsWith('-setup.exe'), (v, a) => `tabby-${v}-setup-${a}.exe`],
    ['msi', n => n.endsWith('.msi'), (v, a) => `tabby-${v}-setup-${a}.msi`],
    ['dmg', n => n.endsWith('.dmg'), (v, a) => `tabby-${v}-macos-${a}.dmg`],
    ['macos', n => n.endsWith('.app.tar.gz'), (v, a) => `tabby-${v}-macos-${a}.app.tar.gz`],
]

/** The [bundle file, artifact name] pairs to copy */
export function plan (bundleDir: string, version: string, arch: string): [string, string][] {
    const copies: [string, string][] = []
    for (const [dir, test, name] of RULES) {
        const from = path.join(bundleDir, dir)
        if (!fs.existsSync(from)) {
            continue
        }
        for (const file of fs.readdirSync(from)) {
            if (test(file)) {
                copies.push([path.join(from, file), name(version, arch)])
                if (fs.existsSync(path.join(from, file + '.sig'))) {
                    copies.push([path.join(from, file + '.sig'), name(version, arch) + '.sig'])
                }
            }
        }
    }
    return copies
}

if (import.meta.main) {
    const { values: args } = parseArgs({
        options: { arch: { type: 'string' }, target: { type: 'string' }, out: { type: 'string', default: 'dist' } },
    })
    if (!args.arch) {
        console.error('--arch is required')
        process.exit(2)
    }
    const bundleDir = path.join(root, 'target', ...args.target ? [args.target] : [], 'release', 'bundle')
    const copies = plan(bundleDir, cargoVersion(), args.arch)
    if (!copies.length) {
        console.error(`No bundles in ${bundleDir}`)
        process.exit(1)
    }
    const out = path.resolve(args.out)
    fs.mkdirSync(out, { recursive: true })
    for (const [from, name] of copies) {
        fs.copyFileSync(from, path.join(out, name))
        console.log(`${path.relative(root, from)} -> ${path.join(path.relative(root, out), name)}`)
    }
}
