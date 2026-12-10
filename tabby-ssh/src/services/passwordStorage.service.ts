import { Injectable, Backend, VaultService } from 'tabby-core'
import { SSHProfile } from '../api'
import { formatOtpSecret, OtpSecret, parseOtpSecret } from '../otp'

const VAULT_SECRET_TYPE_PASSWORD = 'ssh:password'
const VAULT_SECRET_TYPE_PASSPHRASE = 'ssh:key-passphrase'
export const VAULT_SECRET_TYPE_OTP = 'ssh:otp'

@Injectable({ providedIn: 'root' })
export class PasswordStorageService {
    constructor (private vault: VaultService, private backend: Backend) { }

    async savePassword (profile: SSHProfile, password: string, username?: string): Promise<void> {
        const account = username ?? profile.options.user
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForConnection(profile, account)
            this.vault.addSecret({ type: VAULT_SECRET_TYPE_PASSWORD, key, value: password })
        } else {
            if (!account) {
                return
            }
            const key = this.getKeytarKeyForConnection(profile)
            return this.backend.keychain.set(key, account, password)
        }
    }

    async deletePassword (profile: SSHProfile, username?: string): Promise<void> {
        const account = username ?? profile.options.user
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForConnection(profile, account)
            this.vault.removeSecret(VAULT_SECRET_TYPE_PASSWORD, key)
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
        const key = this.getVaultKeyForConnection(profile, username ?? profile.options.user)
        await this.vault.addSecret({ type: VAULT_SECRET_TYPE_OTP, key, value: formatOtpSecret(secret) })
    }

    async deleteOtpSecret (profile: SSHProfile, username?: string): Promise<void> {
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForConnection(profile, username ?? profile.options.user)
            await this.vault.removeSecret(VAULT_SECRET_TYPE_OTP, key)
        }
    }

    async loadOtpSecret (profile: SSHProfile, username?: string): Promise<OtpSecret|null> {
        if (!this.vault.isEnabled()) {
            return null
        }
        const key = this.getVaultKeyForConnection(profile, username ?? profile.options.user)
        const value = (await this.vault.getSecret(VAULT_SECRET_TYPE_OTP, key))?.value
        return value ? parseOtpSecret(value) : null
    }

    async savePrivateKeyPassword (id: string, password: string): Promise<void> {
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForPrivateKey(id)
            this.vault.addSecret({ type: VAULT_SECRET_TYPE_PASSPHRASE, key, value: password })
        } else {
            const key = this.getKeytarKeyForPrivateKey(id)
            return this.backend.keychain.set(key, 'user', password)
        }
    }

    async deletePrivateKeyPassword (id: string): Promise<void> {
        if (this.vault.isEnabled()) {
            const key = this.getVaultKeyForPrivateKey(id)
            this.vault.removeSecret(VAULT_SECRET_TYPE_PASSPHRASE, key)
        } else {
            const key = this.getKeytarKeyForPrivateKey(id)
            await this.backend.keychain.delete(key, 'user')
        }
    }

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
