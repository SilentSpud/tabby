#!/usr/bin/env node
// Writes an electron-updater update-info file (latest.yml, latest-mac.yml, stable.yml, ...) that
// offers a Tauri bundle to installed Electron versions of Tabby: the handover described in
// docs/migration/notes/w3-packaging.md ("Electron → Tauri bridge").
//
//   node scripts/electron-bridge-feed.mjs --file dist/tabby-1.1.0-setup-x64.exe --out dist/latest-x64.yml
//   node scripts/electron-bridge-feed.mjs --file dist/tabby-1.1.0-macos-arm64.zip --out dist/latest-arm64-mac.yml
//
// --file   the bundle electron-updater should install:
//            Windows: the Tauri NSIS setup .exe (signed with the same certificate: electron-updater
//                     checks the publisher), run as `--updated /S --force-run`
//            macOS:   a .zip of the Tauri Tabby.app (`ditto -c -k --keepParent`), installed by
//                     Squirrel.Mac, which requires the same bundle id and signing team
//            Linux:   the Tauri AppImage
// --out    the update-info file name the installed app's provider and channel read
// --version defaults to the version in the file name (tabby-<version>-...)
// --url    defaults to the file's base name (relative to the feed)
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'

export function feed ({ fileName, sha512, size, version, releaseDate, url: fileUrl }) {
    // The YAML subset electron-updater writes and reads; values are quoted where needed.
    const q = s => `'${String(s).replace(/'/g, "''")}'`
    return [
        `version: ${version}`,
        'files:',
        `  - url: ${q(fileUrl ?? fileName)}`,
        `    sha512: ${sha512}`,
        `    size: ${size}`,
        `path: ${q(fileUrl ?? fileName)}`,
        `sha512: ${sha512}`,
        `releaseDate: ${q(releaseDate)}`,
        '',
    ].join('\n')
}

export function versionFromName (name) {
    const m = /^tabby-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+?)?)-(?:setup|macos|linux|portable)-/.exec(name)
    if (!m) {
        throw new Error(`No version in ${name}; pass --version`)
    }
    return m[1]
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
    if (!args.file || !args.out) {
        console.error('usage: electron-bridge-feed.mjs --file <bundle> --out <file.yml> [--version v] [--url u]')
        process.exit(2)
    }
    try {
        const data = fs.readFileSync(args.file)
        const fileName = path.basename(args.file)
        const text = feed({
            fileName,
            url: args.url,
            sha512: crypto.createHash('sha512').update(data).digest('base64'),
            size: data.length,
            version: args.version ?? versionFromName(fileName),
            releaseDate: new Date().toISOString(),
        })
        fs.writeFileSync(args.out, text)
        process.stdout.write(text)
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
