// Kept free of runtime imports so `node --test` can load it without the Tauri shim
import type { SSHAlgorithmType } from './api'

type AlgorithmType = `${SSHAlgorithmType}`
type AlgorithmLists = Record<AlgorithmType, string[]>

/**
 * The algorithms a profile offers by default, most preferred first. russh negotiates in the
 * order of these lists, so the order matters: post-quantum KEX before curve25519, ed25519
 * before ECDSA, AEAD ciphers and ETM MACs first.
 */
export const defaultAlgorithms: AlgorithmLists = {
    kex: [
        'mlkem768x25519-sha256',
        'curve25519-sha256',
        'curve25519-sha256@libssh.org',
        'diffie-hellman-group16-sha512',
        'diffie-hellman-group14-sha256',
        'ext-info-c',
        'ext-info-s',
        'kex-strict-c-v00@openssh.com',
        'kex-strict-s-v00@openssh.com',
    ],
    serverHostKey: [
        'ssh-ed25519',
        'ecdsa-sha2-nistp256',
        'ecdsa-sha2-nistp521',
        'rsa-sha2-256',
        'rsa-sha2-512',
        'ssh-rsa',
    ],
    cipher: [
        'chacha20-poly1305@openssh.com',
        'aes256-gcm@openssh.com',
        'aes256-ctr',
        'aes192-ctr',
        'aes128-ctr',
    ],
    hmac: [
        'hmac-sha2-512-etm@openssh.com',
        'hmac-sha2-256-etm@openssh.com',
        'hmac-sha2-512',
        'hmac-sha2-256',
        'hmac-sha1-etm@openssh.com',
        'hmac-sha1',
    ],
    compression: [
        'none',
    ],
}

/**
 * What older versions used as the default: the lists above sorted alphabetically (compression
 * was never sorted). Profiles that were ever connected have these saved in them.
 */
const legacySortedDefaults: Partial<AlgorithmLists> = {
    kex: [...defaultAlgorithms.kex].sort(),
    serverHostKey: [...defaultAlgorithms.serverHostKey].sort(),
    cipher: [...defaultAlgorithms.cipher].sort(),
    hmac: [...defaultAlgorithms.hmac].sort(),
}

function sameList (a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * The list to negotiate with: the old alphabetically sorted default becomes the current
 * default in preference order. Any other list (customized by the user) is returned as is.
 */
export function preferredAlgorithmList (type: AlgorithmType, list: string[]): string[] {
    const legacy = legacySortedDefaults[type]
    if (legacy && Array.isArray(list) && sameList(list, legacy)) {
        return [...defaultAlgorithms[type]]
    }
    return list
}

/** Rewrites, in place, the lists of one `algorithms` object that hold the old sorted default */
export function migrateAlgorithmLists (algorithms: Partial<Record<string, unknown>> | null | undefined): boolean {
    if (!algorithms || typeof algorithms !== 'object') {
        return false
    }
    let changed = false
    for (const type of Object.keys(legacySortedDefaults) as AlgorithmType[]) {
        const list = algorithms[type]
        if (!Array.isArray(list)) {
            continue
        }
        const migrated = preferredAlgorithmList(type, list)
        if (migrated !== list) {
            algorithms[type] = migrated
            changed = true
        }
    }
    return changed
}

/**
 * Migrates the algorithm lists stored in the config: SSH profiles, the global SSH profile
 * defaults and group defaults. Only lists equal to the old sorted default are touched.
 * Returns whether anything changed (and the config should be saved).
 */
export function migrateStoredAlgorithmLists (store: any): boolean {
    if (!store || typeof store !== 'object') {
        return false
    }
    let changed = false
    for (const profile of Array.isArray(store.profiles) ? store.profiles : []) {
        if (profile?.type === 'ssh') {
            changed = migrateAlgorithmLists(profile.options?.algorithms) || changed
        }
    }
    changed = migrateAlgorithmLists(store.profileDefaults?.ssh?.options?.algorithms) || changed
    for (const group of Array.isArray(store.groups) ? store.groups : []) {
        changed = migrateAlgorithmLists(group?.defaults?.ssh?.options?.algorithms) || changed
    }
    return changed
}

/**
 * Turns an algorithm on or off in a preference list without reordering the others. A newly
 * enabled algorithm goes before the first algorithm that the defaults rank below it, or last
 * when it isn't one of the defaults.
 */
export function toggleAlgorithm (list: string[], type: AlgorithmType, alg: string, enabled: boolean): string[] {
    if (enabled && list.includes(alg)) {
        return [...list]
    }
    const result = list.filter(x => x !== alg)
    if (!enabled) {
        return result
    }
    const rank = (x: string) => {
        const i = defaultAlgorithms[type].indexOf(x)
        return i === -1 ? Infinity : i
    }
    const own = rank(alg)
    const at = own === Infinity ? -1 : result.findIndex(x => rank(x) > own)
    if (at === -1) {
        result.push(alg)
    } else {
        result.splice(at, 0, alg)
    }
    return result
}
