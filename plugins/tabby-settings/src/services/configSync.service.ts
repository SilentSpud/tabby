import * as yaml from 'js-yaml'
import { lastValueFrom, merge } from 'rxjs'
import {
    Backend, Inject, Injectable, ConfigService, HostAppService, Logger, LogService, NotificationsService, Optional, Platform, PlatformService,
    StoredVault, TranslateService, VaultService, serializeConfig,
} from 'tabby-core'
import { ConfigSyncPartProvider } from '../api'

/** Key of the parts' data in an encrypted config's synced document, encrypted like the vault */
const ENCRYPTED_PARTS_KEY = 'encryptedSyncParts'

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

const OPTIONAL_CONFIG_PARTS = ['hotkeys', 'appearance', 'vault']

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

@Injectable({ providedIn: 'root' })
export class ConfigSyncService {
    /** Data kept outside config.yaml that syncs with it */
    readonly parts: ConfigSyncPartProvider[]
    private logger: Logger
    private lastRemoteChange = new Date(0)
    /** `modified_at` of the remote revision the local config was last synced with */
    private revision: { id: number, at: string }|null = null

    constructor (
        log: LogService,
        private platform: PlatformService,
        private hostApp: HostAppService,
        private config: ConfigService,
        private backend: Backend,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private vault: VaultService,
        @Optional() @Inject(ConfigSyncPartProvider) parts: ConfigSyncPartProvider[]|null,
    ) {
        this.parts = parts ?? []
        this.logger = log.create('configSync')
        lastValueFrom(config.ready$).then(() => {
            this.autoSync()
            merge(config.changed$, ...this.parts.map(p => p.changed$)).subscribe(() => {
                if (this.isEnabled() && this.config.store.configSync.auto) {
                    this.upload()
                }
            })
        })
    }

    isAvailable (): boolean {
        return this.hostApp.platform !== Platform.Web
    }

    isEnabled (): boolean {
        return this.isAvailable() &&
            !!this.config.store.configSync.host &&
            !!this.config.store.configSync.token &&
            !!this.config.store.configSync.configID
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

    setConfig (config: Config): void {
        this.config.store.configSync.configID = config.id
        this.config.save()
        this.lastRemoteChange = new Date(config.modified_at)
        this.revision = { id: config.id, at: config.modified_at }
    }

    /** Resolves false when the remote copy changed meanwhile and was downloaded instead */
    async upload (): Promise<boolean> {
        if (!this.isEnabled()) {
            return false
        }
        const id = this.config.store.configSync.configID
        try {
            const data = await this.readConfigDataForSync()
            const remote = await this.getConfig(id)
            const remoteData = yaml.load(remote.content) as any
            for (const part of OPTIONAL_CONFIG_PARTS) {
                if (!this.config.store.configSync.parts[part]) {
                    data[part] = remoteData[part]
                }
            }
            await this.addPartsForUpload(data, remoteData)
            const content = serializeConfig(data)
            // Unknown after a restart: the revision just read still guards against a write in between
            const expected = this.revision && this.revision.id === id ? this.revision.at : remote.modified_at
            const result = await this.updateConfig(id, {
                content,
                last_used_with_version: this.platform.getAppVersion(),
            }, expected)
            this.lastRemoteChange = new Date(result.modified_at)
            this.revision = { id, at: result.modified_at }
            this.logger.debug('Config uploaded')
            return true
        } catch (error) {
            if (error instanceof ConfigSyncHTTPError && error.status === 412) {
                // Retrying would overwrite the other client's change; take it like any remote change
                this.logger.info('Remote config changed since the last sync, downloading')
                await this.download()
                this.notifications.info(this.translate.instant('The synced config was changed elsewhere and has been downloaded'))
                return false
            }
            this.logger.error('Upload failed:', error)
            throw error
        }
    }

    async download (): Promise<void> {
        if (!this.isEnabled()) {
            return
        }
        try {
            const id = this.config.store.configSync.configID
            const config = await this.getConfig(id)
            const data = yaml.load(config.content) as any
            const parts = await this.takePartsFromDownload(data)

            const localData = yaml.load(this.config.readRaw()) as any
            data.configSync = localData.configSync

            if (!data.encrypted) {
                for (const part of OPTIONAL_CONFIG_PARTS) {
                    if (!this.config.store.configSync.parts[part]) {
                        data[part] = localData[part]
                    }
                }
            }

            // Before writing: the save triggers an auto upload, which must expect this revision
            const previous = this.revision
            this.revision = { id, at: config.modified_at }
            this.lastRemoteChange = new Date(config.modified_at)
            await this.writeConfigDataFromSync(data).catch(error => {
                this.revision = previous
                throw error
            })
            for (const [part, value] of parts) {
                await part.write(value).catch(error => this.logger.error(`Could not apply the synced ${part.key}:`, error))
            }
            this.logger.debug('Config downloaded')
        } catch (error) {
            this.logger.error('Download failed:', error)
            throw error
        }
    }

    async delete (config: Config): Promise<void> {
        try {
            await this.deleteConfig(config.id)
            this.logger.debug('Config deleted')
        } catch (error) {
            this.logger.error('Delete failed:', error)
            throw error
        }
    }

    private partEnabled (part: ConfigSyncPartProvider, encrypted: boolean): boolean {
        // An encrypted config syncs whole, as the config's own parts do
        return encrypted || this.config.store.configSync.parts[part.key] !== false
    }

    private async addPartsForUpload (data: any, remoteData: any): Promise<void> {
        const encrypted = !!data.encrypted
        const values: Record<string, unknown> = {}
        for (const part of this.parts) {
            const value = this.partEnabled(part, encrypted) ? await part.read() : remoteData?.[part.key]
            if (value !== null && value !== undefined) {
                values[part.key] = value
            }
        }
        if (!encrypted) {
            Object.assign(data, values)
            return
        }
        if (Object.keys(values).length) {
            const vault = await this.vault.load()
            if (!vault) {
                throw new Error('Vault not configured')
            }
            // Same key as the config itself; no secrets, which are already in the config's vault
            data[ENCRYPTED_PARTS_KEY] = await this.vault.encrypt({ config: values, secrets: [] })
        }
    }

    /** The parts' downloaded data, removed from `data`, for the parts that sync here */
    private async takePartsFromDownload (data: any): Promise<[ConfigSyncPartProvider, unknown][]> {
        let values: Record<string, unknown> = {}
        const stored = data[ENCRYPTED_PARTS_KEY] as StoredVault|undefined
        delete data[ENCRYPTED_PARTS_KEY]
        if (stored) {
            values = (await this.vault.decrypt(stored)).config ?? {}
        }
        for (const part of this.parts) {
            if (part.key in data) {
                values[part.key] = data[part.key]
                delete data[part.key]
            }
        }
        // A document from a client without the part leaves the local data alone
        return this.parts
            .filter(part => part.key in values && this.partEnabled(part, !!data.encrypted))
            .map(part => [part, values[part.key]])
    }

    private async readConfigDataForSync (): Promise<any> {
        const data = yaml.load(await this.platform.loadConfig()) as any
        delete data.configSync
        return data
    }

    private async writeConfigDataFromSync (data: any) {
        await this.platform.saveConfig(serializeConfig(data))
        await this.config.load()
        await this.config.save()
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
            const response = await this.backend.http.request({
                method,
                url,
                headers: {
                    Authorization: `Bearer ${this.config.store.configSync.token}`,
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

    private async autoSync () {
        while (true) {
            try {
                if (this.isEnabled() && this.config.store.configSync.auto) {
                    const cfg = await this.getConfig(this.config.store.configSync.configID)
                    if (new Date(cfg.modified_at) > this.lastRemoteChange) {
                        this.logger.info('Remote config changed, downloading')
                        this.download()
                        this.lastRemoteChange = new Date(cfg.modified_at)
                    }
                }
            } catch (error) {
                this.logger.debug('Recovering from autoSync network error')
            }
            await new Promise(resolve => setTimeout(resolve, 60000))
        }
    }
}
