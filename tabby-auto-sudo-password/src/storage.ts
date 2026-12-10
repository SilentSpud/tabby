import { Injectable, Backend, VaultService } from 'tabby-core'
import { SudoTarget, describeTarget } from './target'

export type { SudoTarget }

export const VAULT_SECRET_TYPE_SUDO_PASSWORD = 'sudo:password'

/**
 * Saved sudo passwords, one per user and host. Like SSH passwords they go to the vault when it is
 * enabled (secret type `sudo:password`, key `{ user, host }`) and to the OS keychain otherwise
 * (service `sudo@<host>`, account `<user>`). Lookups are exact: unlike SSH passwords there is no
 * fallback to a secret saved without a host.
 */
@Injectable({ providedIn: 'root' })
export class SudoPasswordStorage {
    constructor (private vault: VaultService, private backend: Backend) { }

    async load (target: SudoTarget): Promise<string|null> {
        if (this.vault.isEnabled()) {
            const secret = await this.vault.getSecret(VAULT_SECRET_TYPE_SUDO_PASSWORD, this.vaultKey(target), { exact: true })
            return secret?.value ?? null
        }
        try {
            return await this.backend.keychain.get(this.keychainService(target), target.user)
        } catch (error) {
            console.warn(`Failed to load the sudo password for ${describeTarget(target)}`, error)
            return null
        }
    }

    async save (target: SudoTarget, password: string): Promise<void> {
        if (this.vault.isEnabled()) {
            await this.vault.addSecret({ type: VAULT_SECRET_TYPE_SUDO_PASSWORD, key: this.vaultKey(target), value: password })
        } else {
            await this.backend.keychain.set(this.keychainService(target), target.user, password)
        }
    }

    async delete (target: SudoTarget): Promise<void> {
        if (this.vault.isEnabled()) {
            await this.vault.removeSecret(VAULT_SECRET_TYPE_SUDO_PASSWORD, this.vaultKey(target))
        } else {
            await this.backend.keychain.delete(this.keychainService(target), target.user)
        }
    }

    private vaultKey (target: SudoTarget) {
        return { user: target.user, host: target.host }
    }

    private keychainService (target: SudoTarget): string {
        return `sudo@${target.host}`
    }
}
