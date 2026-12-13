import { ModalService, PromptModal, PromptModalProps, PromptResult } from 'tabby-core'
import { SSHProfile } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import type { SocksProxyAuth } from '../russh'

/**
 * The SOCKS5 credentials of one connection attempt: `socksProxyUser` from the profile, the
 * password from the vault or keychain or else a prompt. A remembered password is saved only once
 * the proxy has taken it.
 */
export class SocksProxyCredentials {
    private toSave: string|null = null

    constructor (
        private profile: SSHProfile,
        private passwordStorage: PasswordStorageService,
        private modals: ModalService,
    ) { }

    get username (): string|null {
        return this.profile.options.socksProxyUser || null
    }

    /** Null without a username; throws if the prompt is dismissed */
    async get (options: { prompt?: boolean } = {}): Promise<SocksProxyAuth|null> {
        const username = this.username
        if (!username) {
            return null
        }
        if (!options.prompt) {
            const saved = await this.passwordStorage.loadSocksProxyPassword(this.profile)
            if (saved != null) {
                return { username, password: saved }
            }
        }
        const { socksProxyHost, socksProxyPort } = this.profile.options
        const modal = this.modals.open<PromptModalProps, PromptResult|null>(PromptModal, {
            prompt: `SOCKS proxy password for ${username}@${socksProxyHost}:${socksProxyPort ?? 1080}`,
            password: true,
            showRememberCheckbox: true,
        })
        const result = await modal.result.catch(() => null)
        if (!result) {
            throw new Error('SOCKS proxy authentication cancelled')
        }
        this.toSave = result.remember ? result.value : null
        return { username, password: result.value }
    }

    async accepted (): Promise<void> {
        if (this.toSave != null) {
            await this.passwordStorage.saveSocksProxyPassword(this.profile, this.toSave)
            this.toSave = null
        }
    }

    async rejected (): Promise<void> {
        this.toSave = null
        await this.passwordStorage.deleteSocksProxyPassword(this.profile)
    }
}
