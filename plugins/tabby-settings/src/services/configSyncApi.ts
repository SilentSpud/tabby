import { Backend, ConfigService, Logger, PlatformService } from 'tabby-core'
import type { Change } from '../syncDiff'

export interface Config {
    id: number
    name: string
    content: string
    last_used_with_version: string|null
    created_at: string
    /** Also the revision for `X-Tabby-Expected-Revision`, so kept as the server wrote it */
    modified_at: string
}

/** A non-2xx answer from the sync API */
export class ConfigSyncHTTPError extends Error {
    constructor (message: string, readonly status: number) {
        super(message)
    }
}

/** Where the system keychain keeps the sync token, under `syncTokenAccount()` */
const KEYCHAIN_SERVICE = 'tabby-config-sync'
/** The entry every copy shared before: a portable copy syncing elsewhere overwrote the installed one's token */
const LEGACY_KEYCHAIN_ACCOUNT = 'token'

/** A keychain read is an IPC, and on Linux a D-Bus connection that may raise an unlock prompt */
const TOKEN_REFRESH_MS = 30000

export function normalizeHost (host: string|null|undefined): string {
    return (host ?? '').replace(/\/+$/, '')
}

/** The keychain account of the token for `host` used from the config folder `configDir` */
export async function syncTokenAccount (host: string, configDir: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([normalizeHost(host), configDir])))
    return 'token-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** HTTPS anywhere; plain HTTP only to this machine (`localhost`, `127.0.0.0/8`, `[::1]`) */
export function isAllowedSyncHost (host: string): boolean {
    if (/^https:\/\//i.test(host)) {
        return true
    }
    const match = /^http:\/\/(\[[^\]]+\]|[^/:]+)(:\d+)?$/i.exec(host)
    if (!match) {
        return false
    }
    const hostname = match[1].toLowerCase()
    return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname)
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
export class ConfigSyncApi {
    /** The sync token as the system keychain holds it for `keychainTokenHost`; `configSync.token` only where the keychain can't */
    private keychainToken: string|null = null
    private keychainTokenHost = ''
    private keychainTokenReadAt = 0
    private tokenRead: { host: string, done: Promise<void> }|null = null

    constructor (private options: ConfigSyncApiOptions) { }

    private get config (): ConfigService {
        return this.options.config
    }

    private get logger (): Logger {
        return this.options.logger
    }

    getToken (): string|null {
        // Never another host's token, before the keychain is read again for this one
        const keychainToken = this.keychainTokenHost === normalizeHost(this.config.store.configSync.host) ? this.keychainToken : null
        return this.config.store.configSync.token || keychainToken || null
    }

    /** Stores the token in the system keychain, or in the config where the keychain fails; empty clears it */
    async setToken (token: string|null): Promise<void> {
        token ||= null
        if (this.options.available() && normalizeHost(this.config.store.configSync.host)) {
            try {
                await this.storeToken(token)
                this.config.store.configSync.token = null
                await this.config.save()
                return
            } catch (error) {
                this.logger.error('Could not store the sync token in the system keychain:', error)
                this.options.keychainUnavailable()
            }
        }
        if (!token) {
            // Cleared even if the keychain kept a copy: it comes back only after a restart
            this.keychainToken = null
            this.keychainTokenHost = normalizeHost(this.config.store.configSync.host)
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
        await this.storeToken(token)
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
        await this.storeToken(token)
        await this.options.backend.keychain.delete(KEYCHAIN_SERVICE, LEGACY_KEYCHAIN_ACCOUNT)
        this.logger.info('Moved the shared sync token to this copy\'s own keychain entry')
    }

    /** The keychain account for the current host, or null without one */
    private async keychainAccount (): Promise<{ host: string, account: string }|null> {
        const host = normalizeHost(this.config.store.configSync.host)
        if (!host) {
            return null
        }
        return { host, account: await syncTokenAccount(host, await this.options.configDir()) }
    }

    /** At most every `TOKEN_REFRESH_MS` for the same host, unless `force` */
    async refreshToken (force = false): Promise<void> {
        if (!this.options.available()) {
            return
        }
        const host = normalizeHost(this.config.store.configSync.host)
        const sameHost = this.keychainTokenHost === host
        if (!force && sameHost && Date.now() - this.keychainTokenReadAt < TOKEN_REFRESH_MS) {
            return
        }
        // Callers that overlap share one read, or each would pass the check above
        if (!force && this.tokenRead?.host === host) {
            return this.tokenRead.done
        }
        const read = { host, done: this.readToken() }
        this.tokenRead = read
        try {
            await read.done
        } finally {
            if (this.tokenRead === read) {
                this.tokenRead = null
            }
        }
    }

    private async readToken (): Promise<void> {
        try {
            const key = await this.keychainAccount()
            this.keychainToken = key ? await this.options.backend.keychain.get(KEYCHAIN_SERVICE, key.account) : null
            this.keychainTokenHost = key?.host ?? ''
            this.keychainTokenReadAt = Date.now()
        } catch (error) {
            this.logger.warn('Could not read the sync token from the system keychain:', error)
        }
    }

    private async storeToken (token: string|null): Promise<void> {
        const key = await this.keychainAccount()
        if (!key) {
            throw new Error('No sync host to keep the token for')
        }
        const keychain = this.options.backend.keychain
        if (token) {
            await keychain.set(KEYCHAIN_SERVICE, key.account, token)
            // Some backends accept a write and keep nothing (no Secret Service, the browser build)
            if (await keychain.get(KEYCHAIN_SERVICE, key.account) !== token) {
                throw new Error('The keychain did not keep the token')
            }
        } else {
            await keychain.delete(KEYCHAIN_SERVICE, key.account)
        }
        this.keychainToken = token
        this.keychainTokenHost = key.host
        this.keychainTokenReadAt = Date.now()
    }

    /** Reads the token for the host now set, as after the host changes */
    async reloadToken (): Promise<string|null> {
        await this.refreshToken(true)
        return this.getToken()
    }

    async getConfigs (): Promise<Config[]> {
        return this.request('GET', '/api/1/configs')
    }

    async getConfig (id: number): Promise<Config> {
        return this.request('GET', `/api/1/configs/${id}`)
    }

    /** With `expectedRevision`, a server that supports it refuses the write with 412 if the config changed since */
    async updateConfig (id: number, data: Partial<Config>, expectedRevision?: string): Promise<Config> {
        return this.request('PATCH', `/api/1/configs/${id}`, {
            data,
            headers: expectedRevision ? { 'X-Tabby-Expected-Revision': expectedRevision } : {},
        })
    }

    /** Per-setting changes, merged by the server into whatever the config holds now */
    async updateSettings (id: number, changes: Change[]): Promise<Config> {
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

    async deleteConfig (id: number): Promise<any> {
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
