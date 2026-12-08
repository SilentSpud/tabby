#!/usr/bin/env node
// Writes a Tauri config overlay for CI from the environment and prints its path, for
// `tauri build --config "$(node scripts/tauri-ci-config.mjs)"`. Every part is optional, so
// forks and pull requests build unsigned bundles without any secret.
//
// Updater (docs/migration/notes/w3-packaging.md, "Updates"):
//   TAURI_SIGNING_PRIVATE_KEY (+ _PASSWORD)  read by the Tauri CLI; when set, updater artifacts
//                                            (.sig files, .app.tar.gz) are created
//   TAURI_UPDATER_PUBKEY                     public key baked into the app (required with the
//                                            private key, so a build never ships the placeholder)
//   TAURI_UPDATER_ENDPOINT                   update manifest URL(s), comma separated; Tauri
//                                            fills in {{target}}, {{arch}}, {{current_version}}
// Windows signing (DigiCert KeyLocker, the secrets the Electron workflow used):
//   SM_KEYPAIR_ALIAS                         sign every binary and installer with
//                                            scripts/sign-windows.mjs (smctl)
// macOS signing and notarization need no overlay: the Tauri CLI reads APPLE_CERTIFICATE,
// APPLE_CERTIFICATE_PASSWORD, APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID itself.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as url from 'node:url'

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..')

export function overlay (env = process.env, platform = process.platform) {
    const config = {}
    const bundle = () => config.bundle ??= {}
    const updater = () => {
        config.plugins ??= {}
        return config.plugins.updater ??= {}
    }

    if (env.TAURI_SIGNING_PRIVATE_KEY) {
        if (!env.TAURI_UPDATER_PUBKEY) {
            throw new Error('TAURI_SIGNING_PRIVATE_KEY is set but TAURI_UPDATER_PUBKEY is not')
        }
        bundle().createUpdaterArtifacts = true
    }
    if (env.TAURI_UPDATER_PUBKEY) {
        updater().pubkey = env.TAURI_UPDATER_PUBKEY
    }
    if (env.TAURI_UPDATER_ENDPOINT) {
        updater().endpoints = env.TAURI_UPDATER_ENDPOINT.split(',').map(x => x.trim()).filter(x => x)
    }
    if (platform === 'win32' && env.SM_KEYPAIR_ALIAS) {
        bundle().windows = {
            signCommand: {
                cmd: process.execPath,
                args: [path.join(root, 'scripts', 'sign-windows.mjs'), '%1'],
            },
        }
    }
    return config
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
    try {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-tauri-')), 'tauri.ci.conf.json')
        fs.writeFileSync(file, JSON.stringify(overlay(), null, 2))
        console.log(file)
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
