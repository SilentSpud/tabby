import { Backend, Injectable, TranslateService, VaultService } from 'tabby-core'
import { describeWebSocketUrl } from './url'

const VAULT_SECRET_TYPE = 'websocket:credential'
const KEYCHAIN_ACCOUNT = 'credential'

/**
 * A profile's token or `user:password`, in the vault when it's on, else the keychain; never in
 * the config. Keyed by the URL without its query, so a quick connect finds it too
 */
@Injectable({ providedIn: 'root' })
export class WebSocketCredentialService {
    constructor (
        private vault: VaultService,
        private backend: Backend,
        private translate: TranslateService,
    ) { }

    async load (url: string): Promise<string|null> {
        const key = describeWebSocketUrl(url)
        if (this.vault.isEnabled()) {
            return (await this.vault.getSecret(VAULT_SECRET_TYPE, { url: key }, { exact: true }))?.value ?? null
        }
        try {
            return await this.backend.keychain.get(this.keychainService(key), KEYCHAIN_ACCOUNT)
        } catch (e) {
            console.warn('Could not load the WebSocket credential', e)
            return null
        }
    }

    async save (url: string, value: string): Promise<void> {
        const key = describeWebSocketUrl(url)
        if (this.vault.isEnabled()) {
            await this.vault.addSecret({
                type: VAULT_SECRET_TYPE,
                key: { url: key, description: this.translate.instant('WebSocket credential for {url}', { url: key }) },
                value,
            })
        } else {
            await this.backend.keychain.set(this.keychainService(key), KEYCHAIN_ACCOUNT, value)
        }
    }

    async delete (url: string): Promise<void> {
        const key = describeWebSocketUrl(url)
        if (this.vault.isEnabled()) {
            await this.vault.removeSecret(VAULT_SECRET_TYPE, { url: key })
        } else {
            await this.backend.keychain.delete(this.keychainService(key), KEYCHAIN_ACCOUNT)
        }
    }

    private keychainService (key: string): string {
        return `tabby-websocket:${key}`
    }
}
