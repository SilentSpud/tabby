#!/usr/bin/env node
// Builds the Tauri updater manifest (`latest.json`, static JSON format of tauri-plugin-updater)
// from the artifacts of all CI build jobs, named by scripts/collect-artifacts.mjs.
//
//   node scripts/updater-manifest.mjs --dir artifacts --base-url https://host/path/v1.2.3 \
//       [--version 1.2.3] [--notes "..."] [--out latest.json]
//
// Only bundles the updater can install get an entry, each under its installer-specific key
// (`windows-x86_64-nsis`, `darwin-aarch64-app`, `linux-x86_64-appimage`), and only when its
// `.sig` exists. Generic `{os}-{arch}` keys are not written: a .deb or .rpm install would fall
// back to them and replace itself with an AppImage. Those users update through their package
// repository.
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import { cargoVersion } from './version.mjs'

const ARCH = { x64: 'x86_64', x86_64: 'x86_64', amd64: 'x86_64', arm64: 'aarch64', aarch64: 'aarch64', armv7l: 'armv7', armhf: 'armv7' }
const PATTERNS = [
    [/^tabby-(.+)-setup-([^.]+)\.exe$/, 'windows', 'nsis'],
    [/^tabby-(.+)-macos-([^.]+)\.app\.tar\.gz$/, 'darwin', 'app'],
    [/^tabby-(.+)-linux-([^.]+)\.AppImage$/, 'linux', 'appimage'],
]

export function manifest (files, { version, baseUrl, notes = '', pubDate = new Date().toISOString(), readSig }) {
    const platforms = {}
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

function parseArgs (argv) {
    const args = {}
    for (let i = 0; i < argv.length; i += 2) {
        args[argv[i].replace(/^--/, '')] = argv[i + 1]
    }
    return args
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
    const args = parseArgs(process.argv.slice(2))
    if (!args.dir || !args['base-url']) {
        console.error('usage: updater-manifest.mjs --dir <artifacts> --base-url <url> [--version v] [--notes text] [--out file]')
        process.exit(2)
    }
    try {
        const files = fs.readdirSync(args.dir, { recursive: true }).map(f => path.basename(f.toString()))
        const byName = Object.fromEntries(fs.readdirSync(args.dir, { recursive: true }).map(f => [path.basename(f.toString()), path.join(args.dir, f.toString())]))
        const result = manifest(files, {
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
