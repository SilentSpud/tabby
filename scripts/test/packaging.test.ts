import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { overlay } from '../tauri-ci-config.ts'
import { plan } from '../collect-artifacts.ts'
import { manifest } from '../updater-manifest.ts'

test('CI overlay is empty without secrets', () => {
    assert.deepEqual(overlay({}, 'linux'), {})
    assert.deepEqual(overlay({ SM_KEYPAIR_ALIAS: 'x' }, 'linux'), {})
})

test('CI overlay enables updater artifacts only with a public key', () => {
    assert.throws(() => overlay({ TAURI_SIGNING_PRIVATE_KEY: 'k' }, 'linux'), /TAURI_UPDATER_PUBKEY/)
    const c = overlay({
        TAURI_SIGNING_PRIVATE_KEY: 'k',
        TAURI_UPDATER_PUBKEY: 'pub',
        TAURI_UPDATER_ENDPOINT: 'https://a/latest.json, https://b/latest.json',
    }, 'darwin')
    assert.equal(c.bundle?.createUpdaterArtifacts, true)
    assert.equal(c.plugins?.updater?.pubkey, 'pub')
    assert.deepEqual(c.plugins?.updater?.endpoints, ['https://a/latest.json', 'https://b/latest.json'])
})

test('CI overlay refuses a release with the placeholder public key', () => {
    const placeholder = () => 'REPLACE_WITH_THE_TAURI_UPDATER_PUBLIC_KEY'
    const tag = { GITHUB_REF: 'refs/tags/v1.2.3' }
    assert.throws(() => overlay(tag, 'linux', placeholder), /TAURI_UPDATER_PUBKEY/)
    assert.throws(() => overlay({ ...tag, TAURI_UPDATER_PUBKEY: 'pub' }, 'linux', placeholder), /TAURI_SIGNING_PRIVATE_KEY/)
    assert.equal(overlay({ ...tag, TAURI_UPDATER_PUBKEY: 'pub', TAURI_SIGNING_PRIVATE_KEY: 'k' }, 'linux', placeholder).bundle?.createUpdaterArtifacts, true)
    // A public key committed to tauri.conf.json is enough
    assert.equal(overlay({ ...tag, TAURI_SIGNING_PRIVATE_KEY: 'k' }, 'linux', () => 'pub').bundle?.createUpdaterArtifacts, true)
    assert.deepEqual(overlay({ GITHUB_REF: 'refs/heads/main' }, 'linux', placeholder), {})
})

test('CI overlay signs Windows bundles through smctl', () => {
    const c = overlay({ SM_KEYPAIR_ALIAS: 'alias' }, 'win32')
    assert.equal(c.bundle?.windows?.signCommand.args.at(-1), '%1')
    assert.match(c.bundle?.windows?.signCommand.args[0] ?? '', /sign-windows\.ts$/)
})

test('artifacts get the Electron-era names', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-bundle-'))
    const touch = (f: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
        fs.writeFileSync(path.join(dir, f), '')
    }
    touch('deb/Tabby_1.2.3_amd64.deb')
    touch('appimage/Tabby_1.2.3_amd64.AppImage')
    touch('appimage/Tabby_1.2.3_amd64.AppImage.sig')
    touch('nsis/Tabby_1.2.3_x64-setup.exe')
    touch('macos/Tabby.app.tar.gz')
    touch('macos/Tabby.app/Contents/Info.plist')
    const names = plan(dir, '1.2.3', 'x64').map(([, name]) => name).sort()
    assert.deepEqual(names, [
        'tabby-1.2.3-linux-x64.AppImage',
        'tabby-1.2.3-linux-x64.AppImage.sig',
        'tabby-1.2.3-linux-x64.deb',
        'tabby-1.2.3-macos-x64.app.tar.gz',
        'tabby-1.2.3-setup-x64.exe',
    ])
    fs.rmSync(dir, { recursive: true })
})

test('updater manifest has installer-specific keys for signed bundles only', () => {
    const files = [
        'tabby-1.2.3-nightly.4-setup-x64.exe', 'tabby-1.2.3-nightly.4-setup-x64.exe.sig',
        'tabby-1.2.3-nightly.4-setup-arm64.exe',
        'tabby-1.2.3-nightly.4-macos-arm64.app.tar.gz', 'tabby-1.2.3-nightly.4-macos-arm64.app.tar.gz.sig',
        'tabby-1.2.3-nightly.4-macos-arm64.dmg',
        'tabby-1.2.3-nightly.4-linux-x64.AppImage', 'tabby-1.2.3-nightly.4-linux-x64.AppImage.sig',
        'tabby-1.2.3-nightly.4-linux-x64.deb',
        'tabby-1.2.2-linux-arm64.AppImage', 'tabby-1.2.2-linux-arm64.AppImage.sig',
    ]
    const m = manifest(files, {
        version: '1.2.3-nightly.4',
        baseUrl: 'https://example.invalid/releases/',
        pubDate: '2026-12-08T00:00:00Z',
        readSig: name => `sig of ${name}\n`,
    })
    assert.deepEqual(Object.keys(m.platforms).sort(), ['darwin-aarch64-app', 'linux-x86_64-appimage', 'windows-x86_64-nsis'])
    assert.equal(m.platforms['windows-x86_64-nsis'].url, 'https://example.invalid/releases/tabby-1.2.3-nightly.4-setup-x64.exe')
    assert.equal(m.platforms['windows-x86_64-nsis'].signature, 'sig of tabby-1.2.3-nightly.4-setup-x64.exe.sig')
    assert.equal(m.version, '1.2.3-nightly.4')
    assert.throws(() => manifest(['tabby-1.0.0-linux-x64.deb'], { version: '1.0.0', baseUrl: 'x', readSig: () => '' }))
})

test('the Windows installer template is from the installed Tauri CLI', () => {
    const root = path.join(import.meta.dirname, '../..')
    const from = /tauri-cli-v([\d.]+)/.exec(fs.readFileSync(path.join(root, 'build/windows/installer.nsi'), 'utf8'))?.[1]
    const cli = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/@tauri-apps/cli/package.json'), 'utf8')) as { version: string }
    assert.equal(from, cli.version, 'Refresh build/windows/installer.nsi from the new CLI (see its header)')
})
