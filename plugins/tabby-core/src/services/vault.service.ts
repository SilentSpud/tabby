import { Injectable } from '../di'
import { AsyncSubject, Subject, Observable } from 'rxjs'
import { serializeFunction } from '../utils'
import { UnlockVaultBiometric, UnlockVaultModal, UnlockVaultProps, UnlockVaultResult } from '../components/unlockVaultModal.component.tsx'
import { ModalService } from '../ui/modal'
import type { TranslateService } from '../ui/i18n'
import { NotificationsService } from './notifications.service'
import { SelectorService } from './selector.service'
import { FileProvider } from '../api/fileProvider'
import { PlatformService } from '../api/platform'
import { Backend, BackendError, VaultBiometricAPI, VaultBiometricStatus } from '../api/backend'
import { base64ToBytes, bytesToBase64, bytesToHex, randomBytes } from '../bytes'
import {
    StoredVault, StoredVaultV1, StoredVaultV2, Vault, VaultSecret, VaultSecretKey, VaultDecryptionError,
    clearVaultKeyCache, decryptVault, encryptVault, migrateVaultContent,
} from './vault.crypto'

export { VaultDecryptionError }
export type { StoredVault, StoredVaultV1, StoredVaultV2, Vault, VaultSecret, VaultSecretKey }

/** A secret holding a file, base64 encoded in `value`. */
export interface VaultFileSecret extends VaultSecret {
    key: {
        id: string
        description: string
    }
}

/** Secret type of stored files; key `{ id, description }`. */
export const VAULT_SECRET_TYPE_FILE = 'file'
/** A secret typed at a prompt as it is; key `{ id, description }` */
export const VAULT_SECRET_TYPE_GENERIC = 'secret'
/** An authenticator (TOTP) secret as an `otpauth://totp/` URI, answered with its current code; key `{ id, description }` */
export const VAULT_SECRET_TYPE_TOTP = 'totp'
/** The authenticator secret of an SSH connection, keyed by user, host and port */
export const VAULT_SECRET_TYPE_SSH_OTP = 'ssh:otp'

/** Human-readable name of a vault secret; needs only its type and key, not the vault */
export function describeVaultSecret (translate: TranslateService, secret: Pick<VaultSecret, 'type'|'key'>): string {
    const key = secret.key as any
    if (secret.type === 'ssh:password') {
        return translate.instant('SSH password for {user}@{host}:{port}', key)
    }
    if (secret.type === 'ssh:socks-password') {
        return translate.instant('SOCKS proxy password for {user}@{host}:{port}', key)
    }
    if (secret.type === VAULT_SECRET_TYPE_SSH_OTP) {
        return translate.instant('Authenticator secret for {user}@{host}:{port}', key)
    }
    if (secret.type === 'sudo:password') {
        return translate.instant('sudo password for {user} on {host}', key)
    }
    if (secret.type === 'ssh:key-passphrase') {
        return translate.instant('Passphrase for a private key with hash {hash}...', { hash: String(key.hash ?? '').substring(0, 8) })
    }
    if (secret.type === VAULT_SECRET_TYPE_FILE) {
        return translate.instant('File: {description}', key)
    }
    if (secret.type === VAULT_SECRET_TYPE_TOTP) {
        return translate.instant('Authenticator secret: {description}', key)
    }
    // A plugin's secret (and a generic one): listed by the description its key carries, when it has one
    if (typeof key.description === 'string' && key.description) {
        return key.description
    }
    return translate.instant('Unknown secret of type {type} for {key}', { type: secret.type, key: JSON.stringify(secret.key) })
}

/**
 * What opened the vault in this window: the typed passphrase, or a native biometric session that
 * holds the passphrase on the Rust side (docs/biometric-vault-unlock.md). Kept out of VaultService
 * fields so it isn't reachable through the service.
 */
type VaultKey = { passphrase: string } | { native: true }
let _remembered: VaultKey|null = null
let _forgetTimer: ReturnType<typeof setTimeout>|undefined

/** The encrypted secret store. Methods that need its content prompt for the passphrase when it is locked. */
@Injectable({ providedIn: 'root' })
export class VaultService {
    /** Fires once when the config is loaded */
    get ready$ (): Observable<boolean> { return this.ready }

    /** Emits when the encrypted vault is replaced; the config service then saves it. */
    get contentChanged$ (): Observable<void> { return this.contentChanged }

    store: StoredVault|null = null
    private ready = new AsyncSubject<boolean>()
    private contentChanged = new Subject<void>()
    private unlocking: Promise<VaultKey>|null = null
    private enqueue = serializeFunction((change: () => Promise<any>) => change())

    /** @hidden */
    private constructor (
        private notifications: NotificationsService,
        private modals: ModalService,
        private backend: Backend,
    ) {
        this.getPassphrase = serializeFunction(this.getPassphrase.bind(this))
    }

    /** Creates an empty vault, or erases it when disabling. */
    async setEnabled (enabled: boolean, passphrase?: string): Promise<void> {
        await this.enqueue(async () => {
            if (enabled) {
                if (!this.store) {
                    await this.write(migrateVaultContent({}), passphrase)
                }
            } else {
                this.store = null
                this.forgetPassphrase()
                await this.disableBiometric()
                this.contentChanged.next()
            }
        })
    }

    /** Whether the vault can be read without prompting. */
    isOpen (): boolean {
        return !!_remembered
    }

    /** Locks the vault. */
    forgetPassphrase (): void {
        if (_remembered && 'native' in _remembered) {
            this.backend.vaultBiometric?.endSession().catch(() => null)
        }
        _remembered = null
        clearTimeout(_forgetTimer)
        clearVaultKeyCache()
    }

    /** Decrypts `storage`, asking to unlock when no passphrase is given; throws if that is cancelled. */
    async decrypt (storage: StoredVault, passphrase?: string): Promise<Vault> {
        const key = passphrase ? { passphrase } : await this.unlock(storage)
        try {
            if ('passphrase' in key) {
                return await decryptVault(storage, key.passphrase)
            }
            return migrateVaultContent(await this.biometric().decrypt(storage))
        } catch (e) {
            this.forgetPassphrase()
            if (!passphrase && BackendError.from(e).kind === 'locked') {
                // The native session ran out before the timer here fired
                return this.decrypt(storage)
            }
            if (e instanceof VaultDecryptionError || BackendError.from(e).kind === 'bad_decrypt') {
                this.notifications.error('Incorrect passphrase')
            }
            throw e
        }
    }

    /** The decrypted vault, or null when the vault is not enabled. */
    async load (passphrase?: string): Promise<Vault|null> {
        if (!this.store) {
            return null
        }
        return this.decrypt(this.store, passphrase)
    }

    /** Encrypts `vault`; an explicit `passphrase` becomes the new one. */
    async encrypt (vault: Vault, passphrase?: string): Promise<StoredVault|null> {
        if (passphrase) {
            if (_remembered) {
                const remembered = 'passphrase' in _remembered
                this.forgetPassphrase()
                if (remembered) {
                    _remembered = { passphrase }
                }
            }
            // Always writes the current format: an older vault is upgraded here
            return encryptVault(vault, passphrase, this.store)
        }
        const key = await this.unlock(this.store)
        if ('passphrase' in key) {
            return encryptVault(vault, key.passphrase, this.store)
        }
        try {
            return await this.biometric().encrypt(vault, this.store)
        } catch (e) {
            this.forgetPassphrase()
            if (BackendError.from(e).kind === 'locked') {
                return this.encrypt(vault)
            }
            throw e
        }
    }

    /** Saving with an explicit passphrase sets it, so a biometric enrolment of the old one is dropped */
    async save (vault: Vault, passphrase?: string): Promise<void> {
        await this.enqueue(() => this.write(vault, passphrase))
    }

    /**
     * Runs `change`, which replaces the stored vault by itself, while no other change can. It deadlocks if
     * it awaits a method that changes the vault; loading, decrypting and encrypting are fine.
     */
    async runExclusive <T> (change: () => Promise<T>): Promise<T> {
        return this.enqueue(change)
    }

    /** Re-encrypts the vault as it is now with a new passphrase, unlocking it first */
    async changePassphrase (passphrase: string): Promise<void> {
        await this.changeSecrets(secrets => secrets, passphrase)
    }

    private async write (vault: Vault, passphrase?: string): Promise<void> {
        await this.ready$.toPromise()
        if (passphrase) {
            await this.disableBiometric()
        }
        this.store = await this.encrypt(vault, passphrase)
        this.contentChanged.next()
    }

    /** The typed passphrase; asks for it even while a biometric session has the vault open */
    async getPassphrase (): Promise<string> {
        if (!_remembered || !('passphrase' in _remembered)) {
            const result = await this.openUnlockModal(null)
            this.forgetPassphrase()
            this.remember({ passphrase: result.passphrase }, result.rememberFor)
        }
        return (_remembered as { passphrase: string }).passphrase
    }

    /** Whether Windows Hello / Touch ID can unlock the vault here, and whether it is set up */
    async biometricStatus (): Promise<VaultBiometricStatus> {
        return await this.backend.vaultBiometric?.status().catch(() => null) ?? { method: null, enrolled: false }
    }

    /** Sets up biometric unlock with the typed passphrase, which the native side checks against the vault */
    async enrollBiometric (passphrase: string): Promise<void> {
        await this.ready$.toPromise()
        await this.enqueue(async () => {
            if (!this.store) {
                throw new Error('The vault is not enabled')
            }
            if (this.store.version !== 2) {
                // The native side reads format 2 only
                await this.write(await this.decrypt(this.store, passphrase), passphrase)
            }
            await this.biometric().enroll(passphrase, this.store!)
        })
    }

    /** Removes the biometric enrolment. */
    async disableBiometric (): Promise<void> {
        await this.backend.vaultBiometric?.disable().catch(() => null)
    }

    private biometric (): VaultBiometricAPI {
        if (!this.backend.vaultBiometric) {
            throw new Error('Biometric unlock is not available')
        }
        return this.backend.vaultBiometric
    }

    private remember (key: VaultKey, rememberFor: number): void {
        _remembered = key
        clearTimeout(_forgetTimer)
        // At least a second, to avoid several prompts in a row
        _forgetTimer = setTimeout(() => this.forgetPassphrase(), Math.max(1000, rememberFor * 60000))
    }

    /** One unlock dialog at a time: concurrent callers share it */
    private unlock (storage: StoredVault|null): Promise<VaultKey> {
        if (_remembered) {
            return Promise.resolve(_remembered)
        }
        this.unlocking ??= this.openUnlockModal(storage).then(result => {
            const key: VaultKey = result.biometric ? { native: true } : { passphrase: result.passphrase }
            this.remember(key, result.rememberFor)
            return key
        }).finally(() => { this.unlocking = null })
        return this.unlocking
    }

    /** Offers biometric unlock when it is set up and the native side can open `storage` */
    private async openUnlockModal (storage: StoredVault|null): Promise<UnlockVaultResult> {
        const status = storage?.version === 2 ? await this.biometricStatus() : null
        const biometric: UnlockVaultBiometric|undefined = status?.enrolled && status.method ? {
            method: status.method,
            // Rust's session ends a second after "Do not remember", like the timer above
            unlock: rememberFor => this.biometric().unlock(storage!, Math.max(rememberFor, 1 / 60)),
        } : undefined
        const modal = this.modals.open<UnlockVaultProps, UnlockVaultResult|null>(UnlockVaultModal, { biometric })
        const result = await modal.result.catch(() => null)
        if (!result?.passphrase && !result?.biometric) {
            throw new Error('Vault unlock cancelled')
        }
        return result
    }

    /**
     * Finds a secret whose key has every field of `key`. Unless `exact` is set, a secret saved
     * without a host (like a default user/password used on multiple servers) is the fallback.
     */
    async getSecret (type: string, key: VaultSecretKey, options: { exact?: boolean } = {}): Promise<VaultSecret|null> {
        await this.ready$.toPromise()
        const vault = await this.load()
        if (!vault) {
            return null
        }
        let vaultSecret = vault.secrets.find(s => s.type === type && this.keyMatches(key, s))
        if (!vaultSecret && !options.exact) {
            const anyHost = { ...key, host: '' }
            vaultSecret = vault.secrets.find(s => s.type === type && this.keyMatches(anyHost, s))
        }
        return vaultSecret ?? null
    }

    /** Stores a secret, replacing one with the same type and key. */
    async addSecret (secret: VaultSecret): Promise<void> {
        await this.changeSecrets(secrets => [
            ...secrets.filter(s => s.type !== secret.type || !this.keyMatches(secret.key, s)),
            secret,
        ])
    }

    /** Merges `update` into the stored secret matching `secret`, if there is one. */
    async updateSecret (secret: VaultSecret, update: VaultSecret): Promise<void> {
        await this.changeSecrets(secrets => {
            const target = secrets.find(s => s.type === secret.type && this.keyMatches(secret.key, s))
            if (!target) {
                return null
            }
            Object.assign(target, update)
            return secrets
        })
    }

    /** Deletes the secrets of this type whose key has every field of `key`. */
    async removeSecret (type: string, key: VaultSecretKey): Promise<void> {
        await this.changeSecrets(secrets => secrets.filter(s => s.type !== type || !this.keyMatches(key, s)))
    }

    /** Adds secrets from another vault, replacing only those with exactly the same type and key */
    async importSecrets (imported: VaultSecret[]): Promise<void> {
        const id = (s: VaultSecret) => JSON.stringify([s.type, s.key])
        const ids = new Set(imported.map(id))
        await this.changeSecrets(secrets => [...secrets.filter(s => !ids.has(id(s))), ...imported])
    }

    /** Saves the secrets `change` returns, or nothing for `null` */
    private async changeSecrets (change: (secrets: VaultSecret[]) => VaultSecret[]|null, passphrase?: string): Promise<void> {
        // Unlocked ahead of its turn, so that waiting changes share one dialog and its cancellation
        const unlocked = this.ready$.toPromise().then(() => this.store && this.unlock(this.store))
        unlocked.catch(() => null)
        await this.enqueue(async () => {
            await unlocked
            const vault = await this.load()
            const secrets = vault && change(vault.secrets)
            if (secrets) {
                vault.secrets = secrets
                await this.write(vault, passphrase)
            }
        })
    }

    private keyMatches (key: VaultSecretKey, secret: VaultSecret): boolean {
        return Object.keys(key).every(k => secret.key[k] === key[k])
    }

    /** Set by the config service to the vault found in the config. */
    setStore (store: StoredVault): void {
        this.store = store
        this.ready.next(true)
        this.ready.complete()
    }

    /** Whether a vault exists. */
    isEnabled (): boolean {
        return !!this.store
    }
}


@Injectable()
export class VaultFileProvider extends FileProvider {
    name = 'Vault'
    prefix = 'vault://'

    constructor (
        private vault: VaultService,
        private platform: PlatformService,
        private selector: SelectorService,
    ) {
        super()
    }

    async isAvailable (): Promise<boolean> {
        return this.vault.isEnabled()
    }

    async selectAndStoreFile (description: string): Promise<string> {
        const vault = await this.vault.load()
        if (!vault) {
            throw new Error('Vault is locked')
        }
        const files = vault.secrets.filter(x => x.type === VAULT_SECRET_TYPE_FILE) as VaultFileSecret[]
        if (files.length) {
            const result = await this.selector.show<VaultFileSecret|null>('Select file', [
                {
                    name: 'Add a new file',
                    icon: 'nf nf-fa-plus',
                    result: null,
                },
                ...files.map(f => ({
                    name: f.key.description,
                    icon: 'nf nf-fa-file',
                    result: f,
                })),
            ]).catch(() => null)
            if (result) {
                return `${this.prefix}${result.key.id}`
            }
        }
        return this.addNewFile(description)
    }

    async addNewFile (description: string): Promise<string> {
        const transfers = await this.platform.startUpload()
        if (!transfers.length) {
            throw new Error('Nothing selected')
        }
        const transfer = transfers[0]
        const id = bytesToHex(randomBytes(32))
        await this.vault.addSecret({
            type: VAULT_SECRET_TYPE_FILE,
            key: {
                id,
                description: `${description} (${transfer.getName()})`,
            },
            value: bytesToBase64(await transfer.readAll()),
        })
        return `${this.prefix}${id}`
    }

    async retrieveFile (key: string): Promise<Uint8Array> {
        if (!key.startsWith(this.prefix)) {
            throw new Error('Incorrect type')
        }
        const secret = await this.vault.getSecret(VAULT_SECRET_TYPE_FILE, { id: key.substring(this.prefix.length) })
        if (!secret) {
            throw new Error('Not found')
        }
        return base64ToBytes(secret.value)
    }
}
