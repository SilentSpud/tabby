#!/usr/bin/env node
// The app version has one source of truth: `[workspace.package] version` in the root Cargo.toml.
// tauri.conf.json has no `version`, so `tauri build` takes it from the tabby-app crate, and
// CARGO_PKG_VERSION, `tabby --version`, `app_info().version` and the bundle names all agree.
// If the root package.json has a `version`, it must be the same.
//
//   node scripts/version.mjs              print the version
//   node scripts/version.mjs --check      fail if package.json disagrees with Cargo.toml
//   node scripts/version.mjs --set 1.2.3  write it to Cargo.toml (and package.json if it has one)
//   node scripts/version.mjs --from-git   --set from `git describe --tags`, like the Electron
//                                         builds did: v1.2.3 → 1.2.3; 4 commits after v1.2.3 →
//                                         1.2.4-nightly.$REV (REV defaults to 0); with no tag at
//                                         all (a fork's copy has none), Cargo.toml's version as a
//                                         nightly: 1.0.0-alpha.1 → 1.0.0-alpha.1.nightly.$REV
//
// Release CI runs `--from-git` before `tauri build`. A version must be valid semver; Windows
// bundles additionally need major/minor ≤ 255 and patch ≤ 65535.
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import { execFileSync } from 'node:child_process'

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..')
const cargoPath = path.join(root, 'Cargo.toml')
const packagePath = path.join(root, 'package.json')
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-.]+)?$/
// The `version = "..."` line inside `[workspace.package]`
const CARGO_VERSION = /(\[workspace\.package\][^[]*?\nversion\s*=\s*")([^"]+)(")/

export function cargoVersion (text = fs.readFileSync(cargoPath, 'utf8')) {
    const m = CARGO_VERSION.exec(text)
    if (!m) {
        throw new Error('No [workspace.package] version in Cargo.toml')
    }
    return m[2]
}

export function versionFromDescribe (describe, rev = '0') {
    // v1.0.238 or v1.0.238-183-g7d5c264e
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-(\d+)-g[0-9a-f]+)?$/.exec(describe.trim())
    if (!m) {
        throw new Error(`Unexpected git describe output: ${describe}`)
    }
    const [, major, minor, patch, distance] = m
    if (!distance) {
        return `${major}.${minor}.${patch}`
    }
    return `${major}.${minor}.${parseInt(patch) + 1}-nightly.${rev}`
}

// For a checkout with no tags: the Cargo.toml version, marked as a nightly build
export function nightlyOf (version, rev = '0') {
    return `${version}${version.includes('-') ? '.' : '-'}nightly.${rev}`
}

function describe () {
    try {
        // web-v* tags are Tabby Web's
        return execFileSync('git', ['describe', '--tags', '--match', 'v[0-9]*'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
        if (/No names found|No tags can describe/.test(String(e.stderr))) {
            return null
        }
        throw e
    }
}

export function validate (version) {
    const m = SEMVER.exec(version)
    if (!m) {
        throw new Error(`Not a semver version: ${version}`)
    }
    const [major, minor, patch] = m.slice(1, 4).map(Number)
    if (major > 255 || minor > 255 || patch > 65535) {
        throw new Error(`Windows installers need major/minor ≤ 255 and patch ≤ 65535: ${version}`)
    }
    return version
}

function setVersion (version) {
    validate(version)
    const cargo = fs.readFileSync(cargoPath, 'utf8')
    cargoVersion(cargo)
    fs.writeFileSync(cargoPath, cargo.replace(CARGO_VERSION, `$1${version}$3`))
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'))
    if (pkg.version !== undefined) {
        pkg.version = version
        fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
    }
    console.log(version)
}

function main (args) {
    if (args[0] === '--set') {
        if (!args[1]) {
            throw new Error('--set needs a version')
        }
        setVersion(args[1].replace(/^v/, ''))
    } else if (args[0] === '--from-git') {
        const rev = process.env.REV ?? '0'
        const described = describe()
        setVersion(described === null ? nightlyOf(cargoVersion(), rev) : versionFromDescribe(described, rev))
    } else if (args[0] === '--check') {
        const version = validate(cargoVersion())
        const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'))
        if (pkg.version !== undefined && pkg.version !== version) {
            throw new Error(`package.json version ${pkg.version} != Cargo.toml version ${version}`)
        }
        const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
        if (tauriConf.version !== undefined) {
            throw new Error('src-tauri/tauri.conf.json must not set `version` (it comes from Cargo.toml)')
        }
        console.log(`version ${version}: ok`)
    } else if (args.length === 0) {
        console.log(cargoVersion())
    } else {
        throw new Error(`Unknown arguments: ${args.join(' ')}`)
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
    try {
        main(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
