/**
 * Vault encryption on WebCrypto. The on-disk format is unchanged from the Node `crypto`
 * implementation: PBKDF2-SHA512 (100k iterations, 8-byte salt) derives a 256-bit key,
 * the JSON content is encrypted with AES-256-CBC (PKCS#7 padding), the ciphertext is stored
 * as base64 and salt and IV as hex.
 */
import { base64ToBytes, bytesToBase64, bytesToHex, hexToBytes, randomBytes, stringToBytes } from '../bytes'

const PBKDF_ITERATIONS = 100000
const PBKDF_DIGEST = 'SHA-512'
const PBKDF_SALT_LENGTH = 64 / 8
const CRYPT_KEY_LENGTH = 256 / 8
const CRYPT_IV_LENGTH = 128 / 8

export interface StoredVault {
    version: number
    contents: string
    keySalt: string
    iv: string
}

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

export interface Vault {
    config: any
    secrets: VaultSecret[]
}

/** Raised when the passphrase is wrong (the Node implementation reported `BAD_DECRYPT`) */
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

async function deriveVaultKey (passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
    const baseKey = await crypto.subtle.importKey('raw', stringToBytes(passphrase) as BufferSource, 'PBKDF2', false, ['deriveKey'])
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: PBKDF_DIGEST, salt: salt as BufferSource, iterations: PBKDF_ITERATIONS },
        baseKey,
        { name: 'AES-CBC', length: CRYPT_KEY_LENGTH * 8 },
        false,
        ['encrypt', 'decrypt'],
    )
}

export async function encryptVault (content: Vault, passphrase: string): Promise<StoredVault> {
    const keySalt = randomBytes(PBKDF_SALT_LENGTH)
    const iv = randomBytes(CRYPT_IV_LENGTH)
    const key = await deriveVaultKey(passphrase, keySalt)

    const plaintext = stringToBytes(JSON.stringify(content))
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv as BufferSource }, key, plaintext as BufferSource))

    return {
        version: 1,
        contents: bytesToBase64(encrypted),
        keySalt: bytesToHex(keySalt),
        iv: bytesToHex(iv),
    }
}

export async function decryptVault (vault: StoredVault, passphrase: string): Promise<Vault> {
    if (vault.version !== 1) {
        throw new Error(`Unsupported vault format version ${vault.version}`)
    }
    const key = await deriveVaultKey(passphrase, hexToBytes(vault.keySalt))
    const iv = hexToBytes(vault.iv)
    const encrypted = base64ToBytes(vault.contents)

    let plaintext: string
    try {
        const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, key, encrypted as BufferSource)
        // fatal: a wrong key that happens to produce valid padding yields garbage, not UTF-8
        plaintext = new TextDecoder('utf-8', { fatal: true }).decode(decrypted)
    } catch {
        throw new VaultDecryptionError()
    }
    let content: any
    try {
        content = JSON.parse(plaintext)
    } catch {
        throw new VaultDecryptionError()
    }
    return migrateVaultContent(content)
}
