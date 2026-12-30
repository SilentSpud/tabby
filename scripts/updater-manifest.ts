#!/usr/bin/env bun
// Builds the Tauri updater manifest (`latest.json`, static JSON format of tauri-plugin-updater)
// from the artifacts of all CI build jobs, named by scripts/collect-artifacts.ts.
//
//   bun scripts/updater-manifest.ts --dir artifacts --base-url https://host/path/v1.2.3 \
//       [--version 1.2.3] [--notes "..."] [--out latest.json]
//
// Only bundles the updater can install get an entry, each under its installer-specific key
// (`windows-x86_64-nsis`, `darwin-aarch64-app`, `linux-x86_64-appimage`), and only when its
// `.sig` exists. Generic `{os}-{arch}` keys are not written: a .deb or .rpm install would fall
// back to them and replace itself with an AppImage. Those users update through their package
// repository.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { cargoVersion } from './version.ts'

const ARCH: Record<string, string | undefined> = { x64: 'x86_64', x86_64: 'x86_64', amd64: 'x86_64', arm64: 'aarch64', aarch64: 'aarch64', armv7l: 'armv7', armhf: 'armv7' }
const PATTERNS: [RegExp, string, string][] = [
    [/^tabby-(.+)-setup-([^.]+)\.exe$/, 'windows', 'nsis'],
    [/^tabby-(.+)-macos-([^.]+)\.app\.tar\.gz$/, 'darwin', 'app'],
    [/^tabby-(.+)-linux-([^.]+)\.AppImage$/, 'linux', 'appimage'],
]

interface ManifestOptions {
    version: string
    baseUrl: string
    notes?: string
    pubDate?: string
    readSig: (name: string) => string
}

export function manifest (files: string[], { version, baseUrl, notes = '', pubDate = new Date().toISOString(), readSig }: ManifestOptions) {
    const platforms: Record<string, { signature: string, url: string }> = {}
    for (const file of files) {
        for (const [re, os, installer] of PATTERNS) {
            const m = re.exec(file)
            if (!m || m[1] !== version || !files.includes(file + '.sig')) {
                continue
            }
            const arch = ARCH[m[2]]
            if (!arch) {
                throw new Error(`Unknown architecture in ${file}`)
            }
            platforms[`${os}-${arch}-${installer}`] = {
                signature: readSig(file + '.sig').trim(),
                url: `${baseUrl.replace(/\/$/, '')}/${encodeURIComponent(file)}`,
            }
        }
    }
    if (!Object.keys(platforms).length) {
        throw new Error(`No signed updater bundles for ${version}`)
    }
    return { version, notes, pub_date: pubDate, platforms }
}

if (import.meta.main) {
    const { values: args } = parseArgs({
        options: {
            dir: { type: 'string' },
            'base-url': { type: 'string' },
            version: { type: 'string' },
            notes: { type: 'string' },
            out: { type: 'string' },
        },
    })
    if (!args.dir || !args['base-url']) {
        console.error('usage: updater-manifest.ts --dir <artifacts> --base-url <url> [--version v] [--notes text] [--out file]')
        process.exit(2)
    }
    try {
        const dir = args.dir
        const byName = Object.fromEntries(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(f => [path.basename(f), path.join(dir, f)]))
        const result = manifest(Object.keys(byName), {
            version: args.version ?? cargoVersion(),
            baseUrl: args['base-url'],
            notes: args.notes ?? '',
            readSig: name => fs.readFileSync(byName[name], 'utf8'),
        })
        const json = JSON.stringify(result, null, 2) + '\n'
        if (args.out) {
            fs.writeFileSync(args.out, json)
        } else {
            process.stdout.write(json)
        }
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
