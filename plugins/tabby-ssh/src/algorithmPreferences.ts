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
        'sntrup761x25519-sha512',
        'sntrup761x25519-sha512@openssh.com',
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
        'ecdsa-sha2-nistp384',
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

// The kex and host key defaults before sntrup761 and nistp384 were added
const previousKex = [
    'mlkem768x25519-sha256',
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'diffie-hellman-group16-sha512',
    'diffie-hellman-group14-sha256',
    'ext-info-c',
    'ext-info-s',
    'kex-strict-c-v00@openssh.com',
    'kex-strict-s-v00@openssh.com',
]
const previousServerHostKey = [
    'ssh-ed25519',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp521',
    'rsa-sha2-256',
    'rsa-sha2-512',
    'ssh-rsa',
]
const sorted = (list: string[]) => [...list].sort()

/**
 * Lists that older versions used as the default, and so saved into profiles that were ever
 * connected: the alphabetically sorted lists (compression was never sorted), then the
 * preference-ordered ones before the last change to the defaults.
 */
export const formerDefaults: Partial<Record<AlgorithmType, string[][]>> = {
    kex: [sorted(previousKex), previousKex],
    serverHostKey: [sorted(previousServerHostKey), previousServerHostKey],
    cipher: [sorted(defaultAlgorithms.cipher)],
    hmac: [sorted(defaultAlgorithms.hmac)],
}

function sameList (a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * The list to negotiate with: a former default becomes the current default. Any other list
 * (customized by the user) is returned as is.
 */
export function preferredAlgorithmList (type: AlgorithmType, list: string[]): string[] {
    if (Array.isArray(list) && formerDefaults[type]?.some(former => sameList(list, former))) {
        return [...defaultAlgorithms[type]]
    }
    return list
}

/** Rewrites, in place, the lists of one `algorithms` object that hold a former default */
export function migrateAlgorithmLists (algorithms: Partial<Record<string, unknown>> | null | undefined): boolean {
    if (!algorithms || typeof algorithms !== 'object') {
        return false
    }
    let changed = false
    for (const type of Object.keys(formerDefaults) as AlgorithmType[]) {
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
 * defaults and group defaults. Only lists equal to a former default are touched.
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
