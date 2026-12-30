#!/usr/bin/env bun
// Writes a Tauri config overlay for CI from the environment and prints its path, for
// `tauri build --config "$(bun scripts/tauri-ci-config.ts)"`. Every part is optional, so
// forks and pull requests build unsigned bundles without any secret.
//
// Updater (docs/migration/notes/w3-packaging.md, "Updates"):
//   TAURI_SIGNING_PRIVATE_KEY (+ _PASSWORD)  read by the Tauri CLI; when set, updater artifacts
//                                            (.sig files, .app.tar.gz) are created
//   TAURI_UPDATER_PUBKEY                     public key baked into the app (required with the
//                                            private key, so a build never ships the placeholder)
//   TAURI_UPDATER_ENDPOINT                   update manifest URL(s), comma separated; Tauri
//                                            fills in {{target}}, {{arch}}, {{current_version}}
// A release tag (GITHUB_REF refs/tags/v*) requires the private key and a real public key, from
// TAURI_UPDATER_PUBKEY or tauri.conf.json, so no release ships an updater that can't verify.
// Windows signing (DigiCert KeyLocker, the secrets the Electron workflow used):
//   SM_KEYPAIR_ALIAS                         sign every binary and installer with
//                                            scripts/sign-windows.ts (smctl)
// macOS signing and notarization need no overlay: the Tauri CLI reads APPLE_CERTIFICATE,
// APPLE_CERTIFICATE_PASSWORD, APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID itself.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')

export const PUBKEY_PLACEHOLDER = 'REPLACE_WITH_THE_TAURI_UPDATER_PUBLIC_KEY'

/** The parts of tauri.conf.json the overlay sets */
interface Overlay {
    bundle?: {
        createUpdaterArtifacts?: boolean
        windows?: { signCommand: { cmd: string, args: string[] } }
    }
    plugins?: { updater?: { pubkey?: string, endpoints?: string[] } }
}

function basePubkey (): string | undefined {
    return JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).plugins?.updater?.pubkey
}

export function overlay (env: Record<string, string | undefined> = process.env, platform: string = process.platform, base = basePubkey): Overlay {
    const config: Overlay = {}
    const bundle = () => config.bundle ??= {}
    const updater = () => {
        config.plugins ??= {}
        return config.plugins.updater ??= {}
    }

    const hasPubkey = () => {
        const pubkey = env.TAURI_UPDATER_PUBKEY || base()
        return !!pubkey && pubkey !== PUBKEY_PLACEHOLDER
    }
    if (env.GITHUB_REF?.startsWith('refs/tags/v')) {
        if (!hasPubkey()) {
            throw new Error(`${env.GITHUB_REF} is a release, but the updater public key is the placeholder: set the TAURI_UPDATER_PUBKEY variable (docs/migration/notes/w3-packaging.md, "Updates")`)
        }
        if (!env.TAURI_SIGNING_PRIVATE_KEY) {
            throw new Error(`${env.GITHUB_REF} is a release, but the TAURI_SIGNING_PRIVATE_KEY secret is not set`)
        }
    }
    if (env.TAURI_SIGNING_PRIVATE_KEY) {
        if (!hasPubkey()) {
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
                args: [path.join(root, 'scripts', 'sign-windows.ts'), '%1'],
            },
        }
    }
    return config
}

if (import.meta.main) {
    try {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-tauri-')), 'tauri.ci.conf.json')
        fs.writeFileSync(file, JSON.stringify(overlay(), null, 2))
        console.log(file)
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
