import semverGt from 'semver/functions/gt.js'
import semverValid from 'semver/functions/valid.js'

/**
 * Whether the release `remote` (a tag such as `v1.0.239` or `1.0.239`) is newer than the running
 * `current` version. Versions that aren't semver fall back to "different means newer", as before.
 */
export function isNewerVersion (remote: string, current: string): boolean {
    const r = remote.replace(/^v/, '')
    const c = current.replace(/^v/, '')
    if (semverValid(r) && semverValid(c)) {
        return semverGt(r, c)
    }
    return r !== c
}
