import * as childProcess from 'node:child_process'
import semver from 'semver'

/** The version from `git describe`, as a nightly prerelease between tags */
export function getVersion (): string {
    let version = childProcess.execFileSync('git', ['describe', '--tags', '--match', 'v[0-9]*'], { encoding: 'utf-8' })
    version = version.substring(1).trim()
    version = version.replace('-', '-c')

    if (version.includes('-c')) {
        version = semver.inc(version, 'prepatch')!.replace('-0', `-nightly.${process.env.REV ?? 0}`)
    }
    return version
}

/** Built-in plugin packages (all bundled into frontend/, see frontend/src/builtins.ts) */
export const builtinPlugins = [
    'tabby-core',
    'tabby-settings',
    'tabby-terminal',
    'tabby-community-color-schemes',
    'tabby-ssh',
    'tabby-sidebar',
    'tabby-serial',
    'tabby-telnet',
    'tabby-websocket',
    'tabby-local',
    'tabby-tauri',
    'tabby-plugin-manager',
    'tabby-linkifier',
    'tabby-auto-sudo-password',
]

/** API docs: [docs/api/<dir>, package] */
export const packagesWithDocs: [string, string][] = [
    ['.', 'tabby-core'],
    ['terminal', 'tabby-terminal'],
    ['local', 'tabby-local'],
    ['settings', 'tabby-settings'],
    ['ssh', 'tabby-ssh'],
    ['linkifier', 'tabby-linkifier'],
]

/** Packages published to npm (their `typings/`, for third-party plugin authors) */
export const allPackages = [
    ...builtinPlugins,
]
