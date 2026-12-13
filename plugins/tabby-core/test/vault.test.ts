import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as nodeCrypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import {
    clearVaultKeyCache, decryptVault, encryptVault, StoredVault, StoredVaultV1, StoredVaultV2, Vault, VaultDecryptionError, VAULT_KDF_DEFAULTS,
} from '../src/services/vault.crypto'

/** The Node `crypto` implementation of format 1, kept as its reference */
const nodeImpl = {
    async deriveKey (passphrase: string, salt: Buffer): Promise<Buffer> {
        return promisify(nodeCrypto.pbkdf2)(Buffer.from(passphrase), salt, 100000, 32, 'sha512')
    },
    async encrypt (content: Vault, passphrase: string): Promise<StoredVaultV1> {
        const keySalt = nodeCrypto.randomBytes(8)
        const iv = nodeCrypto.randomBytes(16)
        const key = await this.deriveKey(passphrase, keySalt)
        const cipher = nodeCrypto.createCipheriv('aes-256-cbc', key, iv)
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(content), 'utf-8'), cipher.final()])
        return {
            version: 1,
            contents: encrypted.toString('base64'),
            keySalt: keySalt.toString('hex'),
            iv: iv.toString('hex'),
        }
    },
    async decrypt (vault: StoredVaultV1, passphrase: string): Promise<Vault> {
        const key = await this.deriveKey(passphrase, Buffer.from(vault.keySalt, 'hex'))
        const decipher = nodeCrypto.createDecipheriv('aes-256-cbc', key, Buffer.from(vault.iv, 'hex'))
        const encrypted = Buffer.from(vault.contents, 'base64')
        return JSON.parse(decipher.update(encrypted, undefined, 'utf-8') + decipher.final('utf-8'))
    },
}

interface Fixture { passphrase: string, content: Vault, stored: StoredVaultV1 }

// Tests run from the repository root (npm run test:unit)
const fixtures: Fixture[] = JSON.parse(readFileSync('plugins/tabby-core/test/fixtures/vault-node-crypto.json', 'utf8'))

const sample: Vault = {
    config: { a: 1, nested: { list: ['x', 'ÿ', '🎉'] } },
    secrets: [{ type: 'ssh:password', key: { host: 'h', user: 'u' }, value: 'p@ss' }],
}

/** Format 2 decrypted with Node's own Argon2id and AES-GCM, as an independent check of the format */
function nodeDecryptV2 (vault: StoredVaultV2, passphrase: string): Vault {
    const { kdf } = vault
    const key = (nodeCrypto as any).argon2Sync('argon2id', {
        message: Buffer.from(passphrase), nonce: Buffer.from(kdf.salt, 'base64'),
        memory: kdf.memory, passes: kdf.iterations, parallelism: kdf.parallelism, tagLength: 32,
    })
    const data = Buffer.from(vault.contents, 'base64')
    const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(vault.nonce, 'base64'))
    decipher.setAAD(Buffer.from(JSON.stringify([vault.version, vault.cipher, kdf.algorithm, kdf.salt, kdf.memory, kdf.iterations, kdf.parallelism])))
    decipher.setAuthTag(data.subarray(data.length - 16))
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf-8'))
}

/** Flips one bit of a base64 field */
function flipBit (base64: string, byte: number): string {
    const data = Buffer.from(base64, 'base64')
    data[byte] ^= 0x01
    return data.toString('base64')
}

describe('vault crypto: format 1 (read only)', () => {
    it('decrypts vaults written by the Node implementation (fixtures)', async () => {
        assert.ok(fixtures.length >= 3)
        for (const f of fixtures) {
            assert.deepEqual(await decryptVault(f.stored, f.passphrase), f.content)
        }
    })

    it('decrypts fresh Node-encrypted vaults', async () => {
        const stored = await nodeImpl.encrypt(sample, 'node → webcrypto')
        assert.deepEqual(await decryptVault(stored, 'node → webcrypto'), sample)
    })

    it('fills in missing secrets like migrateVaultContent', async () => {
        const stored = await nodeImpl.encrypt({ config: { x: 1 } } as any, 'pw')
        assert.deepEqual(await decryptVault(stored, 'pw'), { config: { x: 1 }, secrets: [] })
    })

    it('reports a wrong passphrase as VaultDecryptionError', async () => {
        for (const f of fixtures) {
            await assert.rejects(decryptVault(f.stored, f.passphrase + '!'), VaultDecryptionError)
        }
        await assert.rejects(decryptVault(fixtures[0].stored, ''), (e: Error) => e.message.includes('BAD_DECRYPT'))
    })

    it('is upgraded to format 2 when saved again', async () => {
        const f = fixtures[0]
        const opened = await decryptVault(f.stored, f.passphrase)
        const upgraded = await encryptVault(opened, f.passphrase, f.stored)
        assert.equal(upgraded.version, 2)
        assert.equal(upgraded.cipher, 'aes-256-gcm')
        assert.deepEqual(await decryptVault(upgraded, f.passphrase), f.content)
        assert.deepEqual(nodeDecryptV2(upgraded, f.passphrase), f.content)
        await assert.rejects(decryptVault(upgraded, f.passphrase + '!'), VaultDecryptionError)
    })
})

describe('vault crypto: format 2', () => {
    it('round-trips with Argon2id and AES-256-GCM, readable by an independent implementation', async () => {
        const stored = await encryptVault(sample, 'webcrypto → node')
        assert.equal(stored.version, 2)
        assert.deepEqual(stored.kdf, { ...VAULT_KDF_DEFAULTS, salt: stored.kdf.salt })
        assert.equal(Buffer.from(stored.kdf.salt, 'base64').length, 16)
        assert.equal(Buffer.from(stored.nonce, 'base64').length, 12)
        assert.equal(Buffer.from(stored.contents, 'base64').length, Buffer.byteLength(JSON.stringify(sample)) + 16)
        assert.deepEqual(await decryptVault(stored, 'webcrypto → node'), sample)
        clearVaultKeyCache()
        assert.deepEqual(await decryptVault(stored, 'webcrypto → node'), sample)
        assert.deepEqual(nodeDecryptV2(stored, 'webcrypto → node'), sample)
    })

    it('uses a fresh nonce on every save and a fresh salt for a new vault or passphrase', async () => {
        const a = await encryptVault(sample, 'pw')
        const b = await encryptVault(sample, 'pw', a)
        const c = await encryptVault(sample, 'pw')
        const d = await encryptVault(sample, 'other', b)
        assert.notEqual(a.nonce, b.nonce)
        // saving over the same vault with the same passphrase may keep the salt (and the derived key)
        assert.equal(a.kdf.salt, b.kdf.salt)
        assert.notEqual(a.kdf.salt, c.kdf.salt)
        assert.notEqual(b.kdf.salt, d.kdf.salt)
        clearVaultKeyCache()
        // without the cached key, the salt is not reused
        assert.notEqual((await encryptVault(sample, 'pw', c)).kdf.salt, c.kdf.salt)
        for (const [vault, passphrase] of [[a, 'pw'], [b, 'pw'], [c, 'pw'], [d, 'other']] as const) {
            assert.deepEqual(await decryptVault(vault, passphrase), sample)
        }
    })

    it('re-keys a vault whose stored KDF parameters are not the current ones', async () => {
        const weak: StoredVaultV2 = { ...await encryptVault(sample, 'pw'), kdf: { algorithm: 'argon2id', salt: 'AAAAAAAAAAAAAAAAAAAAAA==', memory: 64, iterations: 1, parallelism: 1 } }
        // build a valid vault with weaker parameters by hand
        const key = (nodeCrypto as any).argon2Sync('argon2id', { message: Buffer.from('pw'), nonce: Buffer.alloc(16), memory: 64, passes: 1, parallelism: 1, tagLength: 32 })
        const nonce = nodeCrypto.randomBytes(12)
        const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, nonce)
        cipher.setAAD(Buffer.from(JSON.stringify([2, 'aes-256-gcm', 'argon2id', weak.kdf.salt, 64, 1, 1])))
        const body = Buffer.concat([cipher.update(JSON.stringify(sample)), cipher.final(), cipher.getAuthTag()])
        weak.nonce = nonce.toString('base64')
        weak.contents = body.toString('base64')
        assert.deepEqual(await decryptVault(weak, 'pw'), sample)
        const saved = await encryptVault(sample, 'pw', weak)
        assert.deepEqual(saved.kdf, { ...VAULT_KDF_DEFAULTS, salt: saved.kdf.salt })
        assert.notEqual(saved.kdf.salt, weak.kdf.salt)
    })

    it('reports a wrong passphrase as VaultDecryptionError', async () => {
        const stored = await encryptVault(sample, 'pw')
        await assert.rejects(decryptVault(stored, 'pw!'), VaultDecryptionError)
        await assert.rejects(decryptVault(stored, ''), (e: Error) => e.message.includes('BAD_DECRYPT'))
    })

    it('detects tampering with the ciphertext, tag, nonce or header', async () => {
        const stored = await encryptVault(sample, 'pw')
        const length = Buffer.from(stored.contents, 'base64').length
        const tampered: StoredVault[] = [
            { ...stored, contents: flipBit(stored.contents, 0) },
            { ...stored, contents: flipBit(stored.contents, length - 1) },
            { ...stored, contents: Buffer.from(stored.contents, 'base64').subarray(0, length - 1).toString('base64') },
            { ...stored, contents: Buffer.from(stored.contents, 'base64').subarray(0, 8).toString('base64') },
            { ...stored, nonce: flipBit(stored.nonce, 3) },
            { ...stored, kdf: { ...stored.kdf, salt: flipBit(stored.kdf.salt, 0) } },
            { ...stored, kdf: { ...stored.kdf, iterations: stored.kdf.iterations + 1 } },
            { ...stored, kdf: { ...stored.kdf, memory: 2 ** 40 } },
            { ...stored, kdf: { ...stored.kdf, algorithm: 'argon2i' as any } },
            { ...stored, cipher: 'aes-256-cbc' as any },
            { ...stored, nonce: undefined as any },
        ]
        for (const vault of tampered) {
            await assert.rejects(decryptVault(vault, 'pw'), VaultDecryptionError)
        }
        assert.deepEqual(await decryptVault(stored, 'pw'), sample)
    })

    it('rejects unknown versions', async () => {
        await assert.rejects(decryptVault({ ...fixtures[0].stored, version: 3 } as any, fixtures[0].passphrase), /Unsupported vault format version 3/)
    })
})
