import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as nodeCrypto from 'node:crypto'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import * as yaml from 'js-yaml'
import { isLegacyYamlFloat, isLegacyYamlInt, serializeConfig } from '../src/api/configSerialization'
import { clearVaultKeyCache, decryptVault, encryptVault, StoredVaultV1, Vault } from '../src/services/vault.crypto'

// js-yaml 4.1.0 exactly as upstream Tabby ships it (a test-only alias in the root package.json)
const legacy: typeof yaml = createRequire(import.meta.url)('js-yaml-4.1')

/** Both readers: ours (4.3) and upstream Tabby's (4.1) */
const readers = { 'js-yaml 4.3': yaml.load, 'js-yaml 4.1': legacy.load }

function assertReadsBack (data: string, expected: unknown): void {
    for (const [name, load] of Object.entries(readers)) {
        assert.deepEqual(load(data), expected, `${name} reads back what was dumped:\n${data}`)
    }
}

const sample: Vault = {
    config: { a: 1 },
    secrets: [{ type: 'ssh:password', key: { host: 'h', user: 'u' }, value: 'p@ss' }],
}

/** A format 1 vault (PBKDF2 + AES-CBC, hex salt and IV) with a chosen salt */
async function vaultV1 (keySaltHex: string, content: Vault, passphrase: string): Promise<StoredVaultV1> {
    const keySalt = Buffer.from(keySaltHex, 'hex')
    const iv = nodeCrypto.randomBytes(16)
    const key = await promisify(nodeCrypto.pbkdf2)(Buffer.from(passphrase), keySalt, 100000, 32, 'sha512')
    const cipher = nodeCrypto.createCipheriv('aes-256-cbc', key, iv)
    const contents = Buffer.concat([cipher.update(JSON.stringify(content), 'utf-8'), cipher.final()]).toString('base64')
    return { version: 1, contents, keySalt: keySaltHex, iv: iv.toString('hex') }
}

describe('serializeConfig', () => {
    it('documents the bug: plain dump writes a hex salt that js-yaml 4.1 reads as Infinity', () => {
        const data = yaml.dump({ keySalt: '5631e17759586923' })
        assert.equal(data, 'keySalt: 5631e17759586923\n')
        assert.equal((legacy.load(data) as any).keySalt, Infinity)
    })

    it('an encrypted format 1 vault survives dump and load with both readers, and still decrypts', async () => {
        // Salts that look like an overflowing float, a finite float and an integer
        for (const salt of ['5631e17759586923', '7293376e16807802', '0000000000000001', '1234567890123456', '00000000000e0001']) {
            const vault = await vaultV1(salt, sample, 'hunter2')
            const config = { version: 1, encrypted: true, vault }
            const data = serializeConfig(config)
            assert.match(data, new RegExp(`keySalt: (['"])${salt}\\1`), 'the salt is quoted')
            assertReadsBack(data, config)
            for (const load of Object.values(readers)) {
                clearVaultKeyCache()
                assert.deepEqual(await decryptVault((load(data) as any).vault, 'hunter2'), sample)
            }
        }
    })

    it('an encrypted format 2 vault survives dump and load with both readers, and still decrypts', async () => {
        const vault = await encryptVault(sample, 'hunter2')
        const config = { version: 1, encrypted: true, vault }
        const data = serializeConfig(config)
        assertReadsBack(data, config)
        clearVaultKeyCache()
        assert.deepEqual(await decryptVault((legacy.load(data) as any).vault, 'hunter2'), sample)
    })

    it('random hex salts and IVs always read back as the same strings under js-yaml 4.1', () => {
        for (let i = 0; i < 5000; i++) {
            const keySalt = nodeCrypto.randomBytes(8).toString('hex')
            const iv = nodeCrypto.randomBytes(16).toString('hex')
            const config = { vault: { version: 1, keySalt, iv, contents: 'YWJj' } }
            assertReadsBack(serializeConfig(config), config)
        }
    })

    it('quotes every string js-yaml 4.1 would read as a number', () => {
        const tricky = [
            '5631e17759586923', '1e999', '-1E+400', '1_000', '1_0.5', '.5_0', '0x_1F', '0x1F', '0b1_0',
            '0o17', '+12', '-0', '0', '.inf', '-.Inf', '.NaN', '1.', '9'.repeat(400), `0x${'f'.repeat(300)}`,
            // Not numbers for either reader: must stay plain
            'abc', '1_', '_1', '0x', '1e', 'e1', '1.2.3', '12:30', 'v1.0',
        ]
        for (const value of tricky) {
            const config = { value, [value]: 'as a key' }
            const data = serializeConfig(config)
            assertReadsBack(data, config)
        }
        assert.equal(serializeConfig({ value: 'abc' }), 'value: abc\n')
        assert.equal(serializeConfig({ value: '12:30' }), yaml.dump({ value: '12:30' }))
    })

    it('matches js-yaml 4.1\'s own int and float resolvers', () => {
        const { int, float } = (legacy as any).types
        const alphabet = ['0', '1', '7', '9', 'a', 'e', 'E', 'f', 'x', 'b', 'o', '_', '.', '+', '-', 'i', 'n']
        const samples = ['', '.inf', '.NaN', '-.INF', '.nan', '+.Inf']
        for (let i = 0; i < 20000; i++) {
            let s = ''
            const length = 1 + Math.floor(Math.random() * 6)
            for (let j = 0; j < length; j++) {
                s += alphabet[Math.floor(Math.random() * alphabet.length)]
            }
            samples.push(s)
        }
        for (const s of samples) {
            assert.equal(isLegacyYamlInt(s), int.resolve(s), `int ${JSON.stringify(s)}`)
            assert.equal(isLegacyYamlFloat(s), float.resolve(s), `float ${JSON.stringify(s)}`)
        }
    })

    it('leaves ordinary config output unchanged', () => {
        const config = {
            version: 1,
            appearance: { theme: 'Follow the color scheme', css: '/* custom */\nbody {\n    color: red;\n}\n' },
            profiles: [{ name: 'local', type: 'local', options: { command: '/bin/zsh', args: ['-l'], env: {} }, weight: -1 }],
            hotkeys: { 'new-tab': ['Ctrl-Shift-T'] },
            terminal: { fontSize: 14, lineHeight: 1.2, bell: false, cursor: null, since: '2026-01-01' },
        }
        assert.equal(serializeConfig(config), yaml.dump(config))
        assertReadsBack(serializeConfig(config), config)
    })
})
