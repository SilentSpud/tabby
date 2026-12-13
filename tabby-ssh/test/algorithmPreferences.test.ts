import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultAlgorithms, formerDefaults, migrateAlgorithmLists, migrateStoredAlgorithmLists, preferredAlgorithmList, toggleAlgorithm } from '../src/algorithmPreferences.ts'

const sorted = (list: string[]) => [...list].sort()
const TYPES = ['kex', 'serverHostKey', 'cipher', 'hmac'] as const
// The first version's default: alphabetically sorted
const oldSorted = (type: typeof TYPES[number]) => formerDefaults[type]![0]

test('defaults are in preference order, not alphabetical', () => {
    assert.equal(defaultAlgorithms.kex[0], 'mlkem768x25519-sha256')
    assert.ok(defaultAlgorithms.kex.indexOf('mlkem768x25519-sha256') < defaultAlgorithms.kex.indexOf('curve25519-sha256'))
    assert.equal(defaultAlgorithms.serverHostKey[0], 'ssh-ed25519')
    assert.equal(defaultAlgorithms.cipher[0], 'chacha20-poly1305@openssh.com')
    assert.equal(defaultAlgorithms.hmac[0], 'hmac-sha2-512-etm@openssh.com')
    for (const type of TYPES) {
        assert.notDeepEqual(defaultAlgorithms[type], sorted(defaultAlgorithms[type]), type)
    }
})

test('every former default is negotiated as the current default', () => {
    for (const type of TYPES) {
        assert.equal(sorted(oldSorted(type)).join(), oldSorted(type).join(), type)
        for (const former of formerDefaults[type]!) {
            assert.deepEqual(preferredAlgorithmList(type, [...former]), defaultAlgorithms[type])
        }
    }
    // The previous preference-ordered lists, before sntrup761 and nistp384
    assert.deepEqual(preferredAlgorithmList('kex', defaultAlgorithms.kex.filter(x => !x.startsWith('sntrup761'))), defaultAlgorithms.kex)
    assert.deepEqual(preferredAlgorithmList('serverHostKey', defaultAlgorithms.serverHostKey.filter(x => x !== 'ecdsa-sha2-nistp384')), defaultAlgorithms.serverHostKey)
    // The result is a copy, not the shared default
    assert.notEqual(preferredAlgorithmList('kex', oldSorted('kex')), defaultAlgorithms.kex)
})

test('customized lists keep their order', () => {
    const custom = ['aes128-ctr', 'chacha20-poly1305@openssh.com']
    assert.equal(preferredAlgorithmList('cipher', custom), custom)
    // A sorted list that leaves one default out was customized
    const subset = oldSorted('hmac').filter(x => x !== 'hmac-sha1')
    assert.equal(preferredAlgorithmList('hmac', subset), subset)
    // Same algorithms in another non-default order
    const [a, b, ...rest] = defaultAlgorithms.cipher
    const reordered = [b, a, ...rest]
    assert.equal(preferredAlgorithmList('cipher', reordered), reordered)
    // Compression was never sorted, so is never rewritten
    const compression = ['zlib@openssh.com', 'none']
    assert.equal(preferredAlgorithmList('compression', compression), compression)
})

test('migrates stored profiles, profile defaults and group defaults, but not custom lists', () => {
    const customKex = ['curve25519-sha256', 'diffie-hellman-group14-sha256']
    const customCipher = oldSorted('cipher').slice(1)
    const store = {
        profiles: [
            {
                type: 'ssh',
                options: {
                    algorithms: {
                        kex: oldSorted('kex'),
                        serverHostKey: oldSorted('serverHostKey'),
                        cipher: customCipher,
                        hmac: oldSorted('hmac'),
                        compression: ['none'],
                    },
                },
            },
            { type: 'ssh', options: { algorithms: { kex: customKex } } },
            { type: 'ssh', options: { host: 'no-algorithms' } },
            { type: 'local', options: { algorithms: { kex: oldSorted('kex') } } },
        ],
        profileDefaults: { ssh: { options: { algorithms: { cipher: oldSorted('cipher') } } } },
        groups: [
            { id: 'g', defaults: { ssh: { options: { algorithms: { hmac: oldSorted('hmac') } } } } },
            { id: 'h' },
        ],
    }

    assert.equal(migrateStoredAlgorithmLists(store), true)
    const first = store.profiles[0].options.algorithms!
    assert.deepEqual(first.kex, defaultAlgorithms.kex)
    assert.deepEqual(first.serverHostKey, defaultAlgorithms.serverHostKey)
    assert.deepEqual(first.hmac, defaultAlgorithms.hmac)
    assert.equal(first.cipher, customCipher)
    assert.deepEqual(first.compression, ['none'])
    assert.equal(store.profiles[1].options.algorithms!.kex, customKex)
    assert.deepEqual(store.profiles[1].options.algorithms!.kex, ['curve25519-sha256', 'diffie-hellman-group14-sha256'])
    assert.deepEqual(store.profiles[3].options.algorithms!.kex, oldSorted('kex'), 'non-SSH profiles are left alone')
    assert.deepEqual(store.profileDefaults.ssh.options.algorithms.cipher, defaultAlgorithms.cipher)
    assert.deepEqual(store.groups[0].defaults!.ssh.options.algorithms.hmac, defaultAlgorithms.hmac)

    // Running it again changes nothing
    assert.equal(migrateStoredAlgorithmLists(store), false)
})

test('migration tolerates missing or odd config', () => {
    assert.equal(migrateStoredAlgorithmLists(undefined), false)
    assert.equal(migrateStoredAlgorithmLists({}), false)
    assert.equal(migrateStoredAlgorithmLists({ profiles: null, groups: 'x', profileDefaults: null }), false)
    assert.equal(migrateAlgorithmLists({ kex: 'not a list' }), false)
    assert.equal(migrateAlgorithmLists(null), false)
})

test('toggling keeps the order and puts re-enabled algorithms at their default rank', () => {
    const without = toggleAlgorithm(defaultAlgorithms.kex, 'kex', 'mlkem768x25519-sha256', false)
    assert.deepEqual(without, defaultAlgorithms.kex.slice(1))
    assert.deepEqual(toggleAlgorithm(without, 'kex', 'mlkem768x25519-sha256', true), defaultAlgorithms.kex)

    const cipher = toggleAlgorithm(defaultAlgorithms.cipher, 'cipher', 'aes256-gcm@openssh.com', false)
    assert.deepEqual(toggleAlgorithm(cipher, 'cipher', 'aes256-gcm@openssh.com', true), defaultAlgorithms.cipher)

    // A custom order is kept; the re-enabled one goes before the first lower-ranked entry
    assert.deepEqual(toggleAlgorithm(['aes128-ctr', 'chacha20-poly1305@openssh.com'], 'cipher', 'aes256-ctr', true),
        ['aes256-ctr', 'aes128-ctr', 'chacha20-poly1305@openssh.com'])
    // Not in the defaults: appended
    assert.deepEqual(toggleAlgorithm(['ssh-ed25519'], 'serverHostKey', 'ssh-mldsa44-ed25519', true), ['ssh-ed25519', 'ssh-mldsa44-ed25519'])
    // Already enabled: unchanged
    assert.deepEqual(toggleAlgorithm(['b', 'a'], 'kex', 'a', true), ['b', 'a'])
    // Never sorts
    assert.deepEqual(toggleAlgorithm(['hmac-sha1', 'hmac-sha2-256'], 'hmac', 'hmac-sha1', false), ['hmac-sha2-256'])
})
