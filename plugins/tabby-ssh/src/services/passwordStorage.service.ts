import { Injectable, Backend, VaultService, VAULT_SECRET_TYPE_SSH_OTP } from 'tabby-core'
import { formatOtpSecret, OtpSecret, parseOtpSecret } from 'tabby-terminal'
import { SSHProfile } from '../api'

const VAULT_SECRET_TYPE_PASSWORD = 'ssh:password'
const VAULT_SECRET_TYPE_PASSPHRASE = 'ssh:key-passphrase'
const VAULT_SECRET_TYPE_SOCKS_PASSWORD = 'ssh:socks-password'

/**
 * The vault key of a connection's authenticator secret (`ssh:otp`), for every reader and writer.
 * Existing vaults hold this exact shape; an unset port is left out when the vault is saved.
 */
export function sshOtpVaultKey (profile: Pick<SSHProfile, 'options'>, username?: string|null): { user: string, host: string, port: number|undefined } {
    return {
        user: username ?? profile.options.user,
        host: profile.options.host,
        port: profile.options.port,
    }
}

/** Stores SSH secrets in the vault when it is enabled, else in the OS keychain. */
@Injectable({ providedIn: 'root' })
export class PasswordStorageService {
    constructor (private vault: VaultService, private backend: Backend) { }

    /** Saves the password for `username`, or the profile's user. Without a vault and a user, nothing is saved. */
    async savePassword (profile: SSHProfile, password: string, username?: string): Promise<void> {
        const account = username ?? profile.options.user
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForConnection(profile, account)
            await this.vault.addSecret({ type: VAULT_SECRET_TYPE_PASSWORD, key, value: password })
        } else {
            if (!account) {
                return
            }
            const key = this.getKeytarKeyForConnection(profile)
            return this.backend.keychain.set(key, account, password)
        }
    }

    /** Removes the saved password for `username`, or the profile's user. */
    async deletePassword (profile: SSHProfile, username?: string): Promise<void> {
        const account = username ?? profile.options.user
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForConnection(profile, account)
            await this.vault.removeSecret(VAULT_SECRET_TYPE_PASSWORD, key)
        } else {
            if (!account) {
                return
            }
            const key = this.getKeytarKeyForConnection(profile)
            await this.backend.keychain.delete(key, account)
        }
    }

    /**
     * With `exact`, only a password saved for this very user, host and port: a vault password
     * saved without a host (used for any host at login) doesn't count.
     */
    async loadPassword (profile: SSHProfile, username?: string, options: { exact?: boolean } = {}): Promise<string|null> {
        const account = username ?? profile.options.user
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForConnection(profile, account)
            return (await this.vault.getSecret(VAULT_SECRET_TYPE_PASSWORD, key, options))?.value ?? null
        } else {
            if (!account) {
                return null
            }
            const key = this.getKeytarKeyForConnection(profile)
            try {
                return await this.backend.keychain.get(key, account)
            } catch (e) {
                console.warn(`Failed to load stored password for ${account}@${profile.options.host}:${profile.options.port ?? 22}`, e)
                return null
            }
        }
    }

    /**
     * Authenticator (TOTP) secrets live only in the vault: the OS keychain would put both factors
     * behind the same login session, while the vault at least adds its own passphrase.
     */
    async saveOtpSecret (profile: SSHProfile, secret: OtpSecret, username?: string): Promise<void> {
        if (!this.vault.isEnabled()) {
            throw new Error('Enable the vault to store authenticator secrets')
        }
        const key = sshOtpVaultKey(profile, username)
        await this.vault.addSecret({ type: VAULT_SECRET_TYPE_SSH_OTP, key, value: formatOtpSecret(secret) })
    }

    /** Removes the authenticator secret from the vault; does nothing without a vault. */
    async deleteOtpSecret (profile: SSHProfile, username?: string): Promise<void> {
        if (this.vault.isEnabled()) {
            const key = sshOtpVaultKey(profile, username)
            await this.vault.removeSecret(VAULT_SECRET_TYPE_SSH_OTP, key)
        }
    }

    /** Whether a secret is stored, even one that no longer parses */
    async hasOtpSecret (profile: SSHProfile, username?: string): Promise<boolean> {
        if (!this.vault.isEnabled()) {
            return false
        }
        const key = sshOtpVaultKey(profile, username)
        return !!(await this.vault.getSecret(VAULT_SECRET_TYPE_SSH_OTP, key))?.value
    }

    /** @deprecated Use `hasOtpSecret()`: secondary verification reads the secret from the vault itself */
    async loadOtpSecret (profile: SSHProfile, username?: string): Promise<OtpSecret|null> {
        if (!this.vault.isEnabled()) {
            return null
        }
        const key = sshOtpVaultKey(profile, username)
        const value = (await this.vault.getSecret(VAULT_SECRET_TYPE_SSH_OTP, key))?.value
        return value ? parseOtpSecret(value) : null
    }

    /** The SOCKS proxy password of `socksProxyUser`, keyed by the proxy rather than the SSH host */
    async saveSocksProxyPassword (profile: SSHProfile, password: string): Promise<void> {
        const key = this.getSocksProxyKey(profile)
        if (!key) {
            return
        }
        if (this.vault.isEnabled()) {
            await this.vault.addSecret({ type: VAULT_SECRET_TYPE_SOCKS_PASSWORD, key, value: password })
        } else {
            await this.backend.keychain.set(this.getKeytarKeyForSocksProxy(key), key.user, password)
        }
    }

    /** Removes the saved password of the profile's SOCKS proxy user. */
    async deleteSocksProxyPassword (profile: SSHProfile): Promise<void> {
        const key = this.getSocksProxyKey(profile)
        if (!key) {
            return
        }
        if (this.vault.isEnabled()) {
            await this.vault.removeSecret(VAULT_SECRET_TYPE_SOCKS_PASSWORD, key)
        } else {
            await this.backend.keychain.delete(this.getKeytarKeyForSocksProxy(key), key.user)
        }
    }

    /** The saved SOCKS proxy password, or null when there is none or the profile names no proxy user. */
    async loadSocksProxyPassword (profile: SSHProfile): Promise<string|null> {
        const key = this.getSocksProxyKey(profile)
        if (!key) {
            return null
        }
        if (this.vault.isEnabled()) {
            return (await this.vault.getSecret(VAULT_SECRET_TYPE_SOCKS_PASSWORD, key, { exact: true }))?.value ?? null
        }
        try {
            return await this.backend.keychain.get(this.getKeytarKeyForSocksProxy(key), key.user)
        } catch (e) {
            console.warn(`Failed to load the stored SOCKS proxy password for ${key.user}@${key.host}:${key.port}`, e)
            return null
        }
    }

    /** Saves a key's passphrase; `id` identifies the key by a hash of its contents. */
    async savePrivateKeyPassword (id: string, password: string): Promise<void> {
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForPrivateKey(id)
            await this.vault.addSecret({ type: VAULT_SECRET_TYPE_PASSPHRASE, key, value: password })
        } else {
            const key = this.getKeytarKeyForPrivateKey(id)
            return this.backend.keychain.set(key, 'user', password)
        }
    }

    /** Removes the passphrase saved under `id`. */
    async deletePrivateKeyPassword (id: string): Promise<void> {
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForPrivateKey(id)
            await this.vault.removeSecret(VAULT_SECRET_TYPE_PASSPHRASE, key)
        } else {
            const key = this.getKeytarKeyForPrivateKey(id)
            await this.backend.keychain.delete(key, 'user')
        }
    }

    /** The passphrase saved under `id`, or null. */
    async loadPrivateKeyPassword (id: string): Promise<string|null> {
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForPrivateKey(id)
            return (await this.vault.getSecret(VAULT_SECRET_TYPE_PASSPHRASE, key))?.value ?? null
        } else {
            const key = this.getKeytarKeyForPrivateKey(id)
            return this.backend.keychain.get(key, 'user')
        }
    }

    private getKeytarKeyForConnection (profile: SSHProfile): string {
        let key = `ssh@${profile.options.host}`
        if (profile.options.port) {
            key = `ssh@${profile.options.host}:${profile.options.port}`
        }
        return key
    }

    private getSocksProxyKey (profile: SSHProfile): { user: string, host: string, port: number }|null {
        const { socksProxyUser, socksProxyHost, socksProxyPort } = profile.options
        if (!socksProxyUser || !socksProxyHost) {
            return null
        }
        return { user: socksProxyUser, host: socksProxyHost, port: socksProxyPort ?? 1080 }
    }

    private getKeytarKeyForSocksProxy (key: { host: string, port: number }): string {
        return `socks@${key.host}:${key.port}`
    }

    private getKeytarKeyForPrivateKey (id: string): string {
        return `ssh-private-key:${id}`
    }

    private getVaultKeyForConnection (profile: SSHProfile, username?: string) {
        return {
            user: username ?? profile.options.user,
            host: profile.options.host,
            port: profile.options.port,
        }
    }

    private getVaultKeyForPrivateKey (id: string) {
        return { hash: id }
    }
}
