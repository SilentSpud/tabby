import { Backend, ConfigService, Logger, PlatformService } from 'tabby-core'
import type { Change } from '../syncDiff'
import { KEYCHAIN_SERVICE, KeychainSecret, keychainAccount } from './configSyncKeychain'
import { type Config, type ConfigID, ConfigSyncHTTPError, type ConfigSyncTarget, isAllowedSyncHost } from './configSyncTarget'

export { type Config, ConfigSyncHTTPError, isAllowedSyncHost } from './configSyncTarget'

/** The entry every copy shared before: a portable copy syncing elsewhere overwrote the installed one's token */
const LEGACY_KEYCHAIN_ACCOUNT = 'token'

export function normalizeHost (host: string|null|undefined): string {
    return (host ?? '').replace(/\/+$/, '')
}

/** The keychain account of the token for `host` used from the config folder `configDir` */
export async function syncTokenAccount (host: string, configDir: string): Promise<string> {
    return keychainAccount('token', [normalizeHost(host), configDir])
}

export interface ConfigSyncApiOptions {
    config: ConfigService
    /** Read on each call: tests and platforms swap its APIs after boot */
    backend: Backend
    platform: PlatformService
    logger: Logger
    /** Without sync (the web build) the keychain is left alone */
    available: () => boolean
    /** Empty without one */
    configDir: () => Promise<string>
    /** The keychain refused the token, so it stays in the config */
    keychainUnavailable: () => void
}

/** The sync server's API and the token it takes, for the host in `configSync.host` */
export class ConfigSyncApi implements ConfigSyncTarget {
    /** The sync token; `configSync.token` holds it only where the keychain can't */
    private keychainToken: KeychainSecret

    constructor (private options: ConfigSyncApiOptions) {
        this.keychainToken = new KeychainSecret({
            backend: options.backend,
            logger: options.logger,
            label: 'sync token',
            available: options.available,
            owner: () => normalizeHost(this.config.store.configSync.host),
            account: async host => syncTokenAccount(host, await options.configDir()),
        })
    }

    private get config (): ConfigService {
        return this.options.config
    }

    private get logger (): Logger {
        return this.options.logger
    }

    location (): string {
        return this.config.store.configSync.host ?? ''
    }

    getToken (): string|null {
        return this.config.store.configSync.token || this.keychainToken.get() || null
    }

    /** Stores the token in the system keychain, or in the config where the keychain fails; empty clears it */
    async setToken (token: string|null): Promise<void> {
        token ||= null
        if (this.options.available() && normalizeHost(this.config.store.configSync.host)) {
            try {
                await this.keychainToken.store(token)
                this.config.store.configSync.token = null
                await this.config.save()
                return
            } catch (error) {
                this.logger.error('Could not store the sync token in the system keychain:', error)
                this.options.keychainUnavailable()
            }
        }
        if (!token) {
            this.keychainToken.forget()
        }
        this.config.store.configSync.token = token
        await this.config.save()
    }

    /** A token from the config, where older versions kept it, goes to the keychain; it stays if the keychain fails */
    async migrateToken (): Promise<void> {
        if (!this.options.available()) {
            return
        }
        await this.refreshToken(true)
        await this.migrateLegacyToken().catch(error => this.logger.warn('Could not move the shared sync token:', error))
        const token = this.config.store.configSync.token
        if (!token || !normalizeHost(this.config.store.configSync.host)) {
            return
        }
        await this.keychainToken.store(token)
        this.config.store.configSync.token = null
        await this.config.save()
        this.logger.info('Moved the sync token to the system keychain')
    }

    /**
     * The token in the entry all copies shared goes to the first copy that starts with a sync host and has no
     * token of its own. That entry names no host, and checking it would mean sending it, so it is deleted
     * once taken: a second copy syncing elsewhere asks for its own token instead of sending this one.
     */
    private async migrateLegacyToken (): Promise<void> {
        const host = normalizeHost(this.config.store.configSync.host)
        if (!host || this.getToken()) {
            return
        }
        const token = await this.options.backend.keychain.get(KEYCHAIN_SERVICE, LEGACY_KEYCHAIN_ACCOUNT)
        if (!token) {
            return
        }
        await this.keychainToken.store(token)
        await this.options.backend.keychain.delete(KEYCHAIN_SERVICE, LEGACY_KEYCHAIN_ACCOUNT)
        this.logger.info('Moved the shared sync token to this copy\'s own keychain entry')
    }

    async refreshToken (force = false): Promise<void> {
        return this.keychainToken.refresh(force)
    }

    /** Reads the token for the host now set, as after the host changes */
    async reloadToken (): Promise<string|null> {
        await this.refreshToken(true)
        return this.getToken()
    }

    async getConfigs (): Promise<Config[]> {
        return this.request('GET', '/api/1/configs')
    }

    async getConfig (id: ConfigID): Promise<Config> {
        return this.request('GET', `/api/1/configs/${id}`)
    }

    /** With `expectedRevision`, a server that supports it refuses the write with 412 if the config changed since */
    async updateConfig (id: ConfigID, data: Partial<Config>, expectedRevision?: string): Promise<Config> {
        return this.request('PATCH', `/api/1/configs/${id}`, {
            data,
            headers: expectedRevision ? { 'X-Tabby-Expected-Revision': expectedRevision } : {},
        })
    }

    /** Per-setting changes, merged by the server into whatever the config holds now */
    async updateSettings (id: ConfigID, changes: Change[]): Promise<Config> {
        return this.request('PATCH', `/api/1/configs/${id}/settings`, {
            data: { changes, last_used_with_version: this.options.platform.getAppVersion() },
        })
    }

    async getUser (): Promise<any> {
        return this.request('GET', '/api/1/user')
    }

    async createNewConfig (name: string): Promise<Config> {
        return this.request('POST', '/api/1/configs', {
            data: {
                name,
            },
        })
    }

    async deleteConfig (id: ConfigID): Promise<any> {
        return this.request('DELETE', `/api/1/configs/${id}`)
    }

    private async request (
        method: 'GET'|'POST'|'PATCH'|'DELETE',
        url: string,
        { data, headers }: { data?: any, headers?: Record<string, string> } = {},
    ) {
        if (this.config.store.configSync.host.endsWith('/')) {
            this.config.store.configSync.host = this.config.store.configSync.host.slice(0, -1)
        }
        const host: string = this.config.store.configSync.host
        // Refuse to sync configuration over a plaintext channel. The remote
        // payload is parsed as YAML and merged into the local config (including
        // profiles whose `command`/`env` are later executed by the terminal),
        // so a network attacker able to MITM cleartext HTTP could achieve
        // arbitrary command execution on the next sync. Require HTTPS, except
        // for a server on this machine (loopback never leaves the host).
        if (!isAllowedSyncHost(host)) {
            const message = `Config sync host must use HTTPS (got: ${host})`
            this.logger.error(message)
            throw new Error(message)
        }
        url = host + url
        // Not the payload: it is the whole config (the log file is plain text on disk)
        this.logger.debug(`${method} ${url}`)
        try {
            // Through the backend: from Rust under Tauri, so the sync API needs no CORS headers
            const response = await this.options.backend.http.request({
                method,
                url,
                headers: {
                    Authorization: `Bearer ${this.getToken()}`,
                    ...data !== undefined ? { 'Content-Type': 'application/json' } : {},
                    ...headers,
                },
                body: data !== undefined ? JSON.stringify(data) : undefined,
            })
            if (response.status < 200 || response.status >= 300) {
                throw new ConfigSyncHTTPError(`${method} ${url} failed: ${response.status} ${response.statusText}`, response.status)
            }
            this.logger.debug(response.status, response.statusText)
            // DELETE returns an empty 204, parse only if there's a body
            return response.body ? JSON.parse(response.body) : undefined
        } catch (error) {
            this.logger.error(error)
            throw error
        }
    }
}
