import { call } from './backend'
import { base64Decode, base64Encode, sha256 } from './encoding'

/** What the plugin returns for a public key (`keys::PublicKeyInfo`). */
export interface PublicKeyInfo {
    algorithm: string
    fingerprint: string
    base64: string
    bytes: number[] | Uint8Array
}

/** npm russh's native `SshPublicKey`. */
export class SshPublicKey {
    private readonly _bytes: Uint8Array

    constructor (private readonly info: PublicKeyInfo) {
        this._bytes = Uint8Array.from(info.bytes)
    }

    algorithm (): string {
        return this.info.algorithm
    }

    /** `SHA256:<base64 without padding>`, as printed by OpenSSH. */
    fingerprint (): string {
        return this.info.fingerprint
    }

    base64 (): string {
        return this.info.base64
    }

    bytes (): Uint8Array {
        return this._bytes.slice()
    }
}

function readSshString (blob: Uint8Array, offset: number): [Uint8Array, number] {
    if (offset + 4 > blob.length) {
        throw new Error('Invalid public key: truncated')
    }
    const len = new DataView(blob.buffer, blob.byteOffset + offset, 4).getUint32(0)
    if (offset + 4 + len > blob.length) {
        throw new Error('Invalid public key: truncated')
    }
    return [blob.subarray(offset + 4, offset + 4 + len), offset + 4 + len]
}

/** The key's algorithm as reported by russh (`rsa-sha2-*` keys are still `ssh-rsa`). */
function blobAlgorithm (blob: Uint8Array): string {
    const [name] = readSshString(blob, 0)
    return new TextDecoder().decode(name)
}

export function publicKeyFromBlob (blob: Uint8Array): SshPublicKey {
    const digest = base64Encode(sha256(blob)).replace(/=+$/, '')
    return new SshPublicKey({
        algorithm: blobAlgorithm(blob),
        fingerprint: `SHA256:${digest}`,
        base64: base64Encode(blob),
        bytes: blob,
    })
}

/**
 * Parses an OpenSSH public key line (`ssh-ed25519 AAAA... comment`). Synchronous like the
 * npm function, so it is done here rather than in Rust; the blob's own algorithm must match
 * the line's (the Rust `ssh_public_key_parse` command does the same with full validation).
 */
export function parsePublicKey (data: string): SshPublicKey {
    const fields = data.trim().split(/\s+/)
    if (fields.length < 2) {
        throw new Error('Invalid public key: expected "<algorithm> <base64> [comment]"')
    }
    let blob: Uint8Array
    try {
        blob = base64Decode(fields[1])
    } catch {
        throw new Error('Invalid public key: bad base64')
    }
    const key = publicKeyFromBlob(blob)
    if (key.algorithm() !== fields[0]) {
        throw new Error(`Invalid public key: algorithm mismatch (${fields[0]} vs ${key.algorithm()})`)
    }
    return key
}

/** What the plugin returns for `ssh_key_parse`. */
export interface ParsedKey {
    keyId: number
    algorithm: string
    publicKey: PublicKeyInfo
}

/** npm russh's native `SshKeyPair`: a handle to a private key held by the Rust side. */
export class SshKeyPair {
    private readonly _publicKey: SshPublicKey

    constructor (readonly keyId: number, readonly algorithm: string, publicKey: PublicKeyInfo) {
        this._publicKey = new SshPublicKey(publicKey)
    }

    publicKey (): SshPublicKey {
        return this._publicKey
    }
}

declare const FinalizationRegistry: any

/** Frees the Rust-side key when its `KeyPair` is garbage collected. */
const keyRegistry = typeof FinalizationRegistry !== 'undefined'
    ? new FinalizationRegistry((keyId: number) => {
        call('ssh_key_free', { keyId }).catch(() => null)
    })
    : null

export class KeyPair {
    protected inner: SshKeyPair

    private constructor (inner: SshKeyPair) {
        this.inner = inner
        keyRegistry?.register(this, inner.keyId)
    }

    get algorithm (): string {
        return this.inner.publicKey().algorithm()
    }

    /** Extra (not in npm russh): the key's public half. */
    get publicKey (): SshPublicKey {
        return this.inner.publicKey()
    }

    /**
     * Fails with `Keys(KeyIsEncrypted)` when a passphrase is needed and
     * `Keys(SshKey(Crypto))` when it is wrong, the same messages as npm russh.
     */
    static async parse (data: string, passphrase?: string): Promise<KeyPair> {
        const parsed = await call<ParsedKey>('ssh_key_parse', { data, passphrase: passphrase ?? null })
        return new KeyPair(new SshKeyPair(parsed.keyId, parsed.algorithm, parsed.publicKey))
    }
}
