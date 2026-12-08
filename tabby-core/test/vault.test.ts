import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as nodeCrypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { decryptVault, encryptVault, StoredVault, Vault, VaultDecryptionError } from '../src/services/vault.crypto'

/** The Node `crypto` implementation the WebCrypto port replaced, kept as the format reference */
const nodeImpl = {
    async deriveKey (passphrase: string, salt: Buffer): Promise<Buffer> {
        return promisify(nodeCrypto.pbkdf2)(Buffer.from(passphrase), salt, 100000, 32, 'sha512')
    },
    async encrypt (content: Vault, passphrase: string): Promise<StoredVault> {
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
    async decrypt (vault: StoredVault, passphrase: string): Promise<Vault> {
        const key = await this.deriveKey(passphrase, Buffer.from(vault.keySalt, 'hex'))
        const decipher = nodeCrypto.createDecipheriv('aes-256-cbc', key, Buffer.from(vault.iv, 'hex'))
        const encrypted = Buffer.from(vault.contents, 'base64')
        return JSON.parse(decipher.update(encrypted, undefined, 'utf-8') + decipher.final('utf-8'))
    },
}

interface Fixture { passphrase: string, content: Vault, stored: StoredVault }

// Tests run from the repository root (npm run test:unit)
const fixtures: Fixture[] = JSON.parse(readFileSync('tabby-core/test/fixtures/vault-node-crypto.json', 'utf8'))

const sample: Vault = {
    config: { a: 1, nested: { list: ['x', 'ÿ', '🎉'] } },
    secrets: [{ type: 'ssh:password', key: { host: 'h', user: 'u' }, value: 'p@ss' }],
}

describe('vault crypto (WebCrypto)', () => {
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

    it('writes vaults the Node implementation can decrypt', async () => {
        const stored = await encryptVault(sample, 'webcrypto → node')
        assert.equal(stored.version, 1)
        assert.match(stored.keySalt, /^[0-9a-f]{16}$/)
        assert.match(stored.iv, /^[0-9a-f]{32}$/)
        assert.match(stored.contents, /^[A-Za-z0-9+/]+=*$/)
        assert.deepEqual(await nodeImpl.decrypt(stored, 'webcrypto → node'), sample)
    })

    it('round-trips and uses a fresh salt and IV each time', async () => {
        const a = await encryptVault(sample, 'pw')
        const b = await encryptVault(sample, 'pw')
        assert.notEqual(a.keySalt, b.keySalt)
        assert.notEqual(a.iv, b.iv)
        assert.deepEqual(await decryptVault(a, 'pw'), sample)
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

    it('rejects unknown versions', async () => {
        await assert.rejects(decryptVault({ ...fixtures[0].stored, version: 2 }, fixtures[0].passphrase), /Unsupported vault format version 2/)
    })
})
