/**
 * Vault encryption on WebCrypto (the desktop app and the web build run the same code).
 *
 * Format 2 (written by every save):
 * ```
 * { version: 2, kdf: { algorithm: 'argon2id', salt, memory, iterations, parallelism },
 *   cipher: 'aes-256-gcm', nonce, contents }
 * ```
 * Argon2id (RFC 9106, `@noble/hashes`) derives a 256-bit key; the JSON content is encrypted
 * with AES-256-GCM under a fresh random 96-bit nonce on every save. `salt`, `nonce` and
 * `contents` (ciphertext followed by the 128-bit tag) are base64. The header (version, cipher and
 * KDF parameters) is authenticated as additional data, so tampering with any field, or a wrong
 * passphrase, fails the GCM tag check. The KDF parameters are stored so they can be raised later:
 * a vault whose parameters differ from {@link VAULT_KDF_DEFAULTS} is re-keyed on its next save.
 *
 * Format 1 (read only; upgraded to format 2 on the next save):
 *   `{ version: 1, contents, keySalt, iv }`: PBKDF2-SHA512 (100k iterations, 8-byte salt),
 *   AES-256-CBC with PKCS#7 padding and no integrity check; contents base64, salt and IV hex.
 */
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { base64ToBytes, bytesToBase64, hexToBytes, randomBytes, stringToBytes } from '../bytes'

const V1_PBKDF_ITERATIONS = 100000
const V1_PBKDF_DIGEST = 'SHA-512'
const CRYPT_KEY_LENGTH = 256 / 8
const GCM_NONCE_LENGTH = 96 / 8
const GCM_TAG_LENGTH = 128 / 8
const ARGON2_SALT_LENGTH = 128 / 8

export interface Argon2idParams {
    algorithm: 'argon2id'
    /** base64 */
    salt: string
    /** Memory cost in KiB */
    memory: number
    iterations: number
    parallelism: number
}

/** OWASP Password Storage Cheat Sheet: Argon2id with 19 MiB of memory, 2 iterations, 1 lane */
export const VAULT_KDF_DEFAULTS: Readonly<Omit<Argon2idParams, 'salt'>> = Object.freeze({
    algorithm: 'argon2id',
    memory: 19456,
    iterations: 2,
    parallelism: 1,
})

/**
 * Upper bounds accepted when reading a vault. The parameters come from the config file (which
 * config sync may have written), so they must not be able to make the KDF run for minutes or
 * exhaust memory.
 */
const ARGON2_LIMITS = { memory: 1024 * 1024, iterations: 64, parallelism: 16 }

/** The old encrypted format, only read. */
export interface StoredVaultV1 {
    version: 1
    /** base64 */
    contents: string
    /** hex */
    keySalt: string
    /** hex */
    iv: string
}

/** The current encrypted format, as kept in the config. */
export interface StoredVaultV2 {
    version: 2
    kdf: Argon2idParams
    cipher: 'aes-256-gcm'
    /** base64 */
    nonce: string
    /** base64: ciphertext followed by the GCM tag */
    contents: string
}

/** An encrypted vault in either format. */
export type StoredVault = StoredVaultV1 | StoredVaultV2

export const VAULT_FORMAT_VERSION = 2

/** One secret; `type` and `key` identify it. */
export interface VaultSecret {
    type: string
    key: VaultSecretKey
    value: string
}

/**
 * Identifies a secret within its type. A plugin's own secret type may include a `description` field, which the Vault
 * settings page shows as the secret's label (the key is otherwise shown as JSON).
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- an open shape: each secret type defines its own key fields
export interface VaultSecretKey { }

/** The decrypted vault: its secrets, and the config when the whole config is encrypted. */
export interface Vault {
    config: any
    secrets: VaultSecret[]
}

/** Raised when the passphrase is wrong or the vault was corrupted or tampered with (the Node implementation reported `BAD_DECRYPT`) */
export class VaultDecryptionError extends Error {
    constructor () {
        super('BAD_DECRYPT: incorrect passphrase or corrupted vault')
        this.name = 'VaultDecryptionError'
    }
}

export function migrateVaultContent (content: any): Vault {
    return {
        config: content.config,
        secrets: content.secrets ?? [],
    }
}

/**
 * The key derived last, so that saving (and the config encryption, which re-encrypts on every
 * config save) doesn't run Argon2 each time. It is only reused for the same passphrase and KDF
 * parameters, and dropped when the vault service forgets the passphrase.
 */
let cachedKey: { passphrase: string, kdf: Argon2idParams, key: CryptoKey }|null = null

export function clearVaultKeyCache (): void {
    cachedKey = null
}

function sameKdf (a: Argon2idParams, b: Argon2idParams): boolean {
    return a.algorithm === b.algorithm && a.salt === b.salt && a.memory === b.memory
        && a.iterations === b.iterations && a.parallelism === b.parallelism
}

function isDefaultKdf (kdf: Argon2idParams): boolean {
    return kdf.algorithm === VAULT_KDF_DEFAULTS.algorithm && kdf.memory === VAULT_KDF_DEFAULTS.memory
        && kdf.iterations === VAULT_KDF_DEFAULTS.iterations && kdf.parallelism === VAULT_KDF_DEFAULTS.parallelism
}

async function deriveArgon2Key (passphrase: string, kdf: Argon2idParams): Promise<CryptoKey> {
    if (cachedKey?.passphrase === passphrase && sameKdf(cachedKey.kdf, kdf)) {
        return cachedKey.key
    }
    const raw = await argon2idAsync(stringToBytes(passphrase), base64ToBytes(kdf.salt), {
        t: kdf.iterations,
        m: kdf.memory,
        p: kdf.parallelism,
        dkLen: CRYPT_KEY_LENGTH,
    })
    try {
        return await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
    } finally {
        raw.fill(0)
    }
}

/** The authenticated header: everything except the nonce (an input to GCM itself) and the ciphertext */
function additionalData (vault: Pick<StoredVaultV2, 'version'|'cipher'|'kdf'>): Uint8Array {
    const { kdf } = vault
    return stringToBytes(JSON.stringify([
        vault.version, vault.cipher, kdf.algorithm, kdf.salt, kdf.memory, kdf.iterations, kdf.parallelism,
    ]))
}

function isInteger (value: unknown, min: number, max: number): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

/** Shape and bounds of a format 2 vault; anything else is reported like a failed decryption */
function validateV2 (vault: StoredVaultV2): void {
    const kdf = vault.kdf as Partial<Argon2idParams>|undefined
    const valid = vault.cipher === 'aes-256-gcm'
        && typeof vault.nonce === 'string' && typeof vault.contents === 'string'
        && kdf?.algorithm === 'argon2id' && typeof kdf.salt === 'string'
        && isInteger(kdf.parallelism, 1, ARGON2_LIMITS.parallelism)
        && isInteger(kdf.memory, 8 * kdf.parallelism, ARGON2_LIMITS.memory)
        && isInteger(kdf.iterations, 1, ARGON2_LIMITS.iterations)
    if (!valid) {
        throw new VaultDecryptionError()
    }
}

/**
 * Encrypts in format 2. Pass the vault being replaced as `previous`: if it is a format 2 vault
 * with the current KDF parameters whose key is still cached for this passphrase, its salt and key
 * are reused (the nonce is always fresh). Otherwise a new salt is drawn and the key derived.
 */
export async function encryptVault (content: Vault, passphrase: string, previous?: StoredVault|null): Promise<StoredVaultV2> {
    let kdf: Argon2idParams
    if (previous?.version === 2 && isDefaultKdf(previous.kdf) && cachedKey?.passphrase === passphrase && sameKdf(cachedKey.kdf, previous.kdf)) {
        kdf = { ...previous.kdf }
    } else {
        kdf = { ...VAULT_KDF_DEFAULTS, salt: bytesToBase64(randomBytes(ARGON2_SALT_LENGTH)) }
    }
    const key = await deriveArgon2Key(passphrase, kdf)
    const header = { version: 2 as const, cipher: 'aes-256-gcm' as const, kdf }
    const nonce = randomBytes(GCM_NONCE_LENGTH)
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: additionalData(header) as BufferSource, tagLength: GCM_TAG_LENGTH * 8 },
        key,
        stringToBytes(JSON.stringify(content)) as BufferSource,
    ))
    cachedKey = { passphrase, kdf, key }
    return {
        ...header,
        nonce: bytesToBase64(nonce),
        contents: bytesToBase64(encrypted),
    }
}

async function decryptV2 (vault: StoredVaultV2, passphrase: string): Promise<Uint8Array> {
    validateV2(vault)
    const nonce = base64ToBytes(vault.nonce)
    const encrypted = base64ToBytes(vault.contents)
    if (base64ToBytes(vault.kdf.salt).length < 8 || nonce.length !== GCM_NONCE_LENGTH || encrypted.length < GCM_TAG_LENGTH) {
        throw new VaultDecryptionError()
    }
    const key = await deriveArgon2Key(passphrase, vault.kdf)
    let decrypted: Uint8Array
    try {
        decrypted = new Uint8Array(await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: additionalData(vault) as BufferSource, tagLength: GCM_TAG_LENGTH * 8 },
            key,
            encrypted as BufferSource,
        ))
    } catch {
        // GCM checks the tag before releasing any plaintext: a wrong key and modified data look the same
        throw new VaultDecryptionError()
    }
    cachedKey = { passphrase, kdf: { ...vault.kdf }, key }
    return decrypted
}

async function decryptV1 (vault: StoredVaultV1, passphrase: string): Promise<Uint8Array> {
    let salt: Uint8Array, iv: Uint8Array
    try {
        salt = hexToBytes(vault.keySalt)
        iv = hexToBytes(vault.iv)
    } catch {
        throw new VaultDecryptionError()
    }
    const encrypted = base64ToBytes(vault.contents)
    const baseKey = await crypto.subtle.importKey('raw', stringToBytes(passphrase) as BufferSource, 'PBKDF2', false, ['deriveKey'])
    const key = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: V1_PBKDF_DIGEST, salt: salt as BufferSource, iterations: V1_PBKDF_ITERATIONS },
        baseKey,
        { name: 'AES-CBC', length: CRYPT_KEY_LENGTH * 8 },
        false,
        ['decrypt'],
    )
    try {
        return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, key, encrypted as BufferSource))
    } catch {
        throw new VaultDecryptionError()
    }
}

export async function decryptVault (vault: StoredVault, passphrase: string): Promise<Vault> {
    let decrypted: Uint8Array
    if (vault.version === 2) {
        decrypted = await decryptV2(vault, passphrase)
    } else if (vault.version === 1) {
        decrypted = await decryptV1(vault, passphrase)
    } else {
        throw new Error(`Unsupported vault format version ${(vault as { version: unknown }).version}`)
    }
    let content: any
    try {
        // fatal: a format 1 vault opened with a wrong key that happens to produce valid padding yields garbage, not UTF-8
        content = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decrypted))
    } catch {
        throw new VaultDecryptionError()
    }
    if (content === null || typeof content !== 'object') {
        throw new VaultDecryptionError()
    }
    return migrateVaultContent(content)
}
