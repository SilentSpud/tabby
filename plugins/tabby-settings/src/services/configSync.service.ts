import * as yaml from 'js-yaml'
import { lastValueFrom, merge } from 'rxjs'
import {
    Backend, Inject, Injectable, ConfigService, HostAppService, Logger, LogService, NotificationsService, Optional, Platform, PlatformService,
    StoredVault, TranslateService, VaultSecret, VaultService, serializeConfig,
} from 'tabby-core'
import { ConfigSyncPartProvider } from '../api'
import { type Change, type DiffOptions, applyChanges, deepEqual, diffSettings, isPlainObject, mergeRemote } from '../syncDiff'

/** Key of the parts' data in an encrypted config's synced document, encrypted like the vault */
const ENCRYPTED_PARTS_KEY = 'encryptedSyncParts'

/** The synced document as of the last sync, in the config directory, for three-way merges across restarts */
const SYNC_BASE_FILE = 'config.sync-base.yaml'

interface SyncBase {
    host: string
    configID: number
    document: any
}

/** An encrypted synced document, decrypted for a three-way merge */
interface OpenedDocument {
    config: any
    secrets: (VaultSecret & { id: string })[]
    parts: Record<string, unknown>
}

function joinPath (dir: string, name: string): string {
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
    return dir.endsWith(sep) ? dir + name : dir + sep + name
}

/** A synced document as the server holds it, without the local `configSync` */
function parseDocument (content: string): any {
    const data = yaml.load(content)
    if (!isPlainObject(data)) {
        return {}
    }
    delete data.configSync
    return data
}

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

function normalizeHost (host: string|null|undefined): string {
    return (host ?? '').replace(/\/+$/, '')
}

/** The keychain account of the token for `host` used from the config folder `configDir` */
export async function syncTokenAccount (host: string, configDir: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([normalizeHost(host), configDir])))
    return 'token-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

const OPTIONAL_CONFIG_PARTS = ['hotkeys', 'appearance', 'vault']

/** Saves within this of each other go up as one */
const UPLOAD_DEBOUNCE_MS = 1000
/** A keychain read is an IPC, and on Linux a D-Bus connection that may raise an unlock prompt */
const TOKEN_REFRESH_MS = 30000

/** The vault's salt, IV and ciphertext only work together, so it never merges field by field */
const DIFF_OPTIONS: DiffOptions = { atomic: ['vault'] }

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
    /** The base in use; with a config directory, read again whenever other windows changed its file */
    private base: SyncBase|null = null
    /** Hosts without per-setting sync (older or upstream servers), this session */
    private wholeDocumentHosts = new Set<string>()
    /** Syncs run one at a time: each one's base is the one the previous left */
    private queue: Promise<unknown> = Promise.resolve()
    /** The sync settings the base was made under: it holds the synced settings in plaintext, so it goes when they change */
    private baseOwner = ''
    /** The sync token as the system keychain holds it for `keychainTokenHost`; `configSync.token` only where the keychain can't */
    private keychainToken: string|null = null
    private keychainTokenHost = ''
    private keychainTokenReadAt = 0
    private configDir: Promise<string>|null = null
    private autoUploadTimer: ReturnType<typeof setTimeout>|null = null
    /** An auto upload waits in the queue, and will see every change made until it starts */
    private autoUploadQueued = false
    /** Set while sync writes the config or a part, whose change events are no local edit to upload */
    private applyingRemote = false
    /** The base file as last read or written, while its mtime and size stay the same */
    private baseFile: { mtime: number, size: number, base: SyncBase|null }|null = null
    /** The local document as of the last config change; callers get copies */
    private localDocument: any|null = null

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
            this.enqueue(async () => {
                // Owner taken after it: taking the token out of the config is no change to sync
                await this.migrateToken().catch(error => this.logger.warn('Could not move the sync token to the system keychain:', error))
                this.baseOwner = this.currentBaseOwner()
                await this.dropUnusableBase()
                this.autoSync()
            })
            config.changed$.subscribe(() => { this.localDocument = null })
            merge(config.changed$, ...this.parts.map(p => p.changed$)).subscribe(() => {
                // Right away: a base under settings since changed must not outlive them
                this.checkBaseOwner()
                if (!this.applyingRemote) {
                    this.scheduleAutoUpload()
                }
            })
        })
    }

    /** Drops the base once the sync settings it was made under change */
    private checkBaseOwner (): void {
        const owner = this.currentBaseOwner()
        if (owner !== this.baseOwner) {
            this.baseOwner = owner
            this.enqueue(() => this.saveBase(null))
        }
    }

    private scheduleAutoUpload (): void {
        if (this.autoUploadTimer) {
            clearTimeout(this.autoUploadTimer)
        }
        this.autoUploadTimer = setTimeout(() => {
            this.autoUploadTimer = null
            if (this.autoUploadQueued) {
                return
            }
            this.autoUploadQueued = true
            this.enqueue(async () => {
                this.autoUploadQueued = false
                const { host, configID } = this.config.store.configSync
                if (host && configID) {
                    // Another window may have set or cleared it
                    await this.refreshToken()
                    this.checkBaseOwner()
                }
                if (this.isEnabled() && this.config.store.configSync.auto) {
                    await this.doUpload()
                }
            }).catch(() => null)
        }, UPLOAD_DEBOUNCE_MS)
    }

    isAvailable (): boolean {
        return this.hostApp.platform !== Platform.Web
    }

    isEnabled (): boolean {
        return this.isAvailable() &&
            !!this.config.store.configSync.host &&
            !!this.getToken() &&
            !!this.config.store.configSync.configID
    }

    getToken (): string|null {
        // Never another host's token, before the keychain is read again for this one
        const keychainToken = this.keychainTokenHost === normalizeHost(this.config.store.configSync.host) ? this.keychainToken : null
        return this.config.store.configSync.token || keychainToken || null
    }

    /** Stores the token in the system keychain, or in the config where the keychain fails; empty clears it */
    async setToken (token: string|null): Promise<void> {
        token ||= null
        if (this.isAvailable() && normalizeHost(this.config.store.configSync.host)) {
            try {
                await this.storeToken(token)
                this.config.store.configSync.token = null
                await this.config.save()
                return
            } catch (error) {
                this.logger.error('Could not store the sync token in the system keychain:', error)
                this.notifications.error(this.translate.instant('The system keychain is unavailable, so the sync token is kept in the config file'))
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
    private async migrateToken (): Promise<void> {
        if (!this.isAvailable()) {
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
        const token = await this.backend.keychain.get(KEYCHAIN_SERVICE, LEGACY_KEYCHAIN_ACCOUNT)
        if (!token) {
            return
        }
        await this.storeToken(token)
        await this.backend.keychain.delete(KEYCHAIN_SERVICE, LEGACY_KEYCHAIN_ACCOUNT)
        this.logger.info('Moved the shared sync token to this copy\'s own keychain entry')
    }

    /** Empty without one */
    private getConfigDir (): Promise<string> {
        this.configDir ??= this.backend.config.dir().catch(() => '')
        return this.configDir
    }

    /** The keychain account for the current host, or null without one */
    private async keychainAccount (): Promise<{ host: string, account: string }|null> {
        const host = normalizeHost(this.config.store.configSync.host)
        if (!host) {
            return null
        }
        return { host, account: await syncTokenAccount(host, await this.getConfigDir()) }
    }

    /** At most every `TOKEN_REFRESH_MS` for the same host, unless `force` */
    private async refreshToken (force = false): Promise<void> {
        if (!this.isAvailable()) {
            return
        }
        const sameHost = this.keychainTokenHost === normalizeHost(this.config.store.configSync.host)
        if (!force && sameHost && Date.now() - this.keychainTokenReadAt < TOKEN_REFRESH_MS) {
            return
        }
        try {
            const key = await this.keychainAccount()
            this.keychainToken = key ? await this.backend.keychain.get(KEYCHAIN_SERVICE, key.account) : null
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
        if (token) {
            await this.backend.keychain.set(KEYCHAIN_SERVICE, key.account, token)
            // Some backends accept a write and keep nothing (no Secret Service, the browser build)
            if (await this.backend.keychain.get(KEYCHAIN_SERVICE, key.account) !== token) {
                throw new Error('The keychain did not keep the token')
            }
        } else {
            await this.backend.keychain.delete(KEYCHAIN_SERVICE, key.account)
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
            data: { changes, last_used_with_version: this.platform.getAppVersion() },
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
        // Its base is cleared below, in order with the syncs that follow
        this.baseOwner = this.currentBaseOwner()
        this.config.save()
        this.lastRemoteChange = new Date(config.modified_at)
        this.revision = { id: config.id, at: config.modified_at }
        // Picking a config means overwriting one side: the next sync is a whole document
        this.base = null
        this.enqueue(() => this.saveBase(null))
    }

    /** Resolves false when the remote copy changed meanwhile and was downloaded instead */
    async upload (): Promise<boolean> {
        return this.enqueue(() => this.doUpload())
    }

    async download (): Promise<void> {
        return this.enqueue(() => this.doDownload())
    }

    private enqueue<T> (fn: () => Promise<T>): Promise<T> {
        const result = this.queue.then(fn)
        this.queue = result.catch(() => undefined)
        return result
    }

    private async doUpload (): Promise<boolean> {
        if (!this.isEnabled()) {
            return false
        }
        const id = this.config.store.configSync.configID
        const base = await this.perSettingBase()
        if (base) {
            const data = await this.readLocalDocument(base)
            if (!data.encrypted) {
                const uploaded = await this.uploadChanges(id, base, data)
                if (uploaded) {
                    return true
                }
            }
        }
        return this.uploadWhole(id)
    }

    private async doDownload (): Promise<void> {
        if (!this.isEnabled()) {
            return
        }
        try {
            const id = this.config.store.configSync.configID
            const config = await this.getConfig(id)
            const remote = parseDocument(config.content)
            const base = await this.perSettingBase()
            const local = base && !remote.encrypted ? await this.readLocalDocument(base) : null
            if (!base || !local || local.encrypted) {
                const pending = await this.mergeWhole(config)
                if (pending === null) {
                    await this.downloadWhole(config)
                } else if (pending) {
                    await this.uploadWhole(id, true)
                }
                return
            }
            await this.mergeIntoLocal(base, local, remote)
            this.revision = { id, at: config.modified_at }
            this.lastRemoteChange = new Date(config.modified_at)
            await this.saveBase(remote)
            this.logger.debug('Config merged')
            // Local changes the remote copy didn't have yet
            if (!await this.uploadChanges(id, remote, await this.readLocalDocument(remote))) {
                await this.uploadWhole(id)
            }
        } catch (error) {
            this.logger.error('Download failed:', error)
            throw error
        }
    }

    /** The base to diff against when this sync can go per setting */
    private async perSettingBase (): Promise<any|null> {
        if (this.wholeDocumentHosts.has(this.config.store.configSync.host)) {
            return null
        }
        const base = await this.loadBase()
        // The server can't merge ciphertext
        return base && !base.encrypted ? base : null
    }

    /**
     * Sends what changed locally since `base`. Resolves false when only a whole document will do (an older
     * server, an encrypted remote copy); the remote changes that arrive with the answer are merged in.
     */
    private async uploadChanges (id: number, base: any, data: any): Promise<boolean> {
        const changes = diffSettings(base, data, DIFF_OPTIONS)
        if (!changes.length) {
            return true
        }
        let result: Config
        try {
            result = await this.updateSettings(id, changes)
        } catch (error) {
            if (!(error instanceof ConfigSyncHTTPError) || ![404, 405, 409].includes(error.status)) {
                this.logger.error('Upload failed:', error)
                throw error
            }
            if (error.status !== 409) {
                // A missing config is a 404 too, and that one is no reason to switch
                await this.getConfig(id)
                this.wholeDocumentHosts.add(this.config.store.configSync.host)
            }
            this.logger.info(`Per-setting sync refused (${error.status}), uploading the whole config`)
            return false
        }
        const remote = parseDocument(result.content)
        const expected = applyChanges(base, changes)
        if (!deepEqual(expected, remote)) {
            // Other clients' changes landed since the base
            await this.mergeIntoLocal(expected, await this.readLocalDocument(expected), remote)
        }
        this.revision = { id, at: result.modified_at }
        this.lastRemoteChange = new Date(result.modified_at)
        await this.saveBase(remote)
        this.logger.debug(`Uploaded ${changes.length} setting change(s)`)
        return true
    }

    /** The local document as it would be uploaded, with the parts that don't sync here as in `remoteData` */
    private async readLocalDocument (remoteData: any): Promise<any> {
        const data = await this.readConfigDataForSync()
        for (const part of OPTIONAL_CONFIG_PARTS) {
            if (!this.config.store.configSync.parts[part]) {
                data[part] = remoteData[part]
            }
        }
        await this.addPartsForUpload(data, remoteData)
        return data
    }

    /** Merges what `remote` changed since `base` into the local config and the parts */
    private async mergeIntoLocal (base: any, local: any, remote: any): Promise<void> {
        const { merged } = mergeRemote(base, local, remote, DIFF_OPTIONS)
        if (deepEqual(merged, local)) {
            return
        }
        const parts = await this.takePartsFromDownload(merged)
        const localData = yaml.load(this.config.readRaw()) as any
        merged.configSync = localData.configSync
        for (const part of OPTIONAL_CONFIG_PARTS) {
            if (!this.config.store.configSync.parts[part]) {
                merged[part] = localData[part]
            }
        }
        await this.writeConfigDataFromSync(merged)
        for (const [part, value] of parts) {
            if (!deepEqual(value, local[part.key])) {
                await this.writePart(part, value)
            }
        }
    }

    /** `merged`: the local config already holds the remote changes that made the last try fail */
    private async uploadWhole (id: number, merged = false): Promise<boolean> {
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
            await this.saveBase(parseDocument(result.content))
            this.logger.debug('Config uploaded')
            return true
        } catch (error) {
            if (!(error instanceof ConfigSyncHTTPError) || error.status !== 412) {
                this.logger.error('Upload failed:', error)
                throw error
            }
        }
        // Retrying as is would overwrite the other client's change
        const remote = await this.getConfig(id)
        if (!merged && await this.mergeWhole(remote) !== null) {
            this.logger.info('Remote config changed since the last sync, merged')
            return this.uploadWhole(id, true)
        }
        return this.askOnConflict(remote, merged)
    }

    /**
     * Three-way merges a document the server can't merge (encrypted, or from a whole-document host) into
     * the local config. Resolves whether the local config has changes the remote lacks, or `null` without
     * a base both sides can be compared with.
     */
    private async mergeWhole (config: Config): Promise<boolean|null> {
        const remote = parseDocument(config.content)
        const base = await this.loadBase()
        const local = await this.readConfigDataForSync()
        if (!base || !!base.encrypted !== !!remote.encrypted || !!local.encrypted !== !!remote.encrypted) {
            return null
        }
        let pending: boolean
        if (remote.encrypted) {
            await this.addPartsForUpload(local, remote)
            let opened: OpenedDocument[]
            try {
                opened = [await this.openEncrypted(base), await this.openEncrypted(local), await this.openEncrypted(remote)]
            } catch (error) {
                // Encrypted with another passphrase
                this.logger.warn('Could not decrypt the synced config to merge it:', error)
                return null
            }
            pending = await this.mergeEncrypted(opened[0], opened[1], opened[2])
        } else {
            await this.mergeIntoLocal(base, await this.readLocalDocument(base), remote)
            pending = diffSettings(remote, await this.readLocalDocument(remote), DIFF_OPTIONS).length > 0
        }
        this.revision = { id: config.id, at: config.modified_at }
        this.lastRemoteChange = new Date(config.modified_at)
        await this.saveBase(remote)
        return pending
    }

    /** An encrypted document's settings, secrets and parts; a secret's type and key are its id, so secrets merge one by one */
    private async openEncrypted (doc: any): Promise<OpenedDocument> {
        const vault = await this.vault.decrypt(doc.vault)
        const parts = doc[ENCRYPTED_PARTS_KEY] ? await this.vault.decrypt(doc[ENCRYPTED_PARTS_KEY]) : null
        return {
            config: vault.config ?? {},
            secrets: (vault.secrets ?? []).map(secret => ({ ...secret, id: JSON.stringify([secret.type, secret.key]) })),
            parts: parts?.config ?? {},
        }
    }

    /** Writes what `remote` changed since `base` into the local config, vault and parts; resolves whether `remote` lacks something */
    private async mergeEncrypted (base: OpenedDocument, local: OpenedDocument, remote: OpenedDocument): Promise<boolean> {
        const { merged } = mergeRemote(base, local, remote)
        if (!deepEqual(merged, local)) {
            const secrets = merged.secrets.map(({ id: _id, ...secret }) => secret)
            const stored = await this.vault.encrypt({ config: merged.config, secrets })
            const localData = yaml.load(this.config.readRaw()) as any
            await this.writeConfigDataFromSync({ vault: stored, encrypted: true, configSync: localData.configSync })
            for (const part of this.parts) {
                if (part.key in merged.parts && !deepEqual(merged.parts[part.key], local.parts[part.key])) {
                    await this.writePart(part, merged.parts[part.key])
                }
            }
        }
        return !deepEqual(merged, remote)
    }

    /**
     * Both sides changed and there's nothing to merge them with, or it changed again after a merge (`merged`): the
     * local config stays unless the user picks the remote one
     */
    private async askOnConflict (config: Config, merged = false): Promise<boolean> {
        const t = (key: string) => this.translate.instant(key)
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: t('The synced config was changed elsewhere'),
            detail: merged
                ? t('It changed again since the last sync. Keep this config and overwrite the synced one, or replace this one with it?')
                : t('There is no earlier sync to merge the changes with. Keep this config and overwrite the synced one, or replace this one with it?'),
            buttons: [t('Keep this config'), t('Use the synced config'), t('Cancel')],
            defaultId: 0,
            cancelId: 2,
        })
        if (response === 0) {
            this.revision = { id: config.id, at: config.modified_at }
            return this.uploadWhole(config.id, true)
        }
        if (response === 1) {
            await this.downloadWhole(config)
            this.notifications.info(t('The synced config was changed elsewhere and has been downloaded'))
        } else {
            // Not asked again until the remote copy changes or there is a local edit
            this.lastRemoteChange = new Date(config.modified_at)
        }
        return false
    }

    private async downloadWhole (config: Config): Promise<void> {
        try {
            const id = config.id
            const data = yaml.load(config.content) as any
            const base = parseDocument(config.content)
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

            // Before writing: an upload queued meanwhile must expect this revision
            const previous = this.revision
            this.revision = { id, at: config.modified_at }
            this.lastRemoteChange = new Date(config.modified_at)
            await this.writeConfigDataFromSync(data).catch(error => {
                this.revision = previous
                throw error
            })
            await this.saveBase(base)
            for (const [part, value] of parts) {
                await this.writePart(part, value)
            }
            this.logger.debug('Config downloaded')
        } catch (error) {
            this.logger.error('Download failed:', error)
            throw error
        }
    }

    private async basePath (): Promise<string|null> {
        // Without a config directory (the browser build) the base lives for the session
        const dir = await this.getConfigDir()
        return dir ? joinPath(dir, SYNC_BASE_FILE) : null
    }

    /** The base for the current host and config, if there is one */
    private async loadBase (): Promise<any|null> {
        const path = await this.basePath()
        if (path) {
            this.base = await this.readBaseFile(path)
        }
        const { host, configID } = this.config.store.configSync
        const base = this.base
        return base && base.host === host && base.configID === configID ? base.document : null
    }

    /** Parsed again only when its mtime or size changes: other windows write it too */
    private async readBaseFile (path: string): Promise<SyncBase|null> {
        let stat: { mtime: number, size: number }
        try {
            stat = await this.backend.fs.stat(path)
        } catch {
            this.baseFile = null
            return null
        }
        if (this.baseFile?.mtime === stat.mtime && this.baseFile.size === stat.size) {
            return this.baseFile.base
        }
        let base: SyncBase|null = null
        try {
            const stored = yaml.load(await this.backend.fs.readTextFile(path)) as SyncBase|null
            if (stored && isPlainObject(stored.document)) {
                base = stored
            }
        } catch {
            // Not the error: a YAML error quotes the file, which holds the config
            this.logger.warn('Could not read the sync base, the next sync takes a whole document')
        }
        this.baseFile = { mtime: stat.mtime, size: stat.size, base }
        return base
    }

    private async saveBase (document: any|null): Promise<void> {
        const { host, configID } = this.config.store.configSync
        this.base = document ? { host, configID, document } : null
        const path = await this.basePath()
        if (!path) {
            return
        }
        try {
            if (this.base) {
                // As private as config.yaml: it holds the same settings. Windows ignores the mode; the profile folder's ACL applies
                await this.backend.fs.writeFile(path, serializeConfig(this.base), { mode: 0o600 })
                const { mtime, size } = await this.backend.fs.stat(path)
                this.baseFile = { mtime, size, base: this.base }
            } else {
                this.baseFile = null
                if (await this.backend.fs.exists(path)) {
                    await this.backend.fs.remove(path)
                }
            }
        } catch (error) {
            this.baseFile = null
            this.logger.warn('Could not save the sync base:', error)
        }
    }

    private currentBaseOwner (): string {
        const { host, configID } = this.config.store.configSync
        return JSON.stringify([this.isEnabled(), host, this.getToken(), configID, !!this.config.store.encrypted])
    }

    /** A base left by a sync since turned off or moved, or a plaintext one under a config encrypted since */
    private async dropUnusableBase (): Promise<void> {
        const base = this.isEnabled() ? await this.loadBase() : null
        if (!base || this.config.store.encrypted && !base.encrypted) {
            await this.saveBase(null)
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
        let remoteValues: Record<string, unknown>|null = null
        for (const part of this.parts) {
            let value = this.partEnabled(part, encrypted) ? await part.read() : null
            // Off here or nothing to send (a file that won't parse): leaving it out would delete the remote copy
            if (value === null || value === undefined) {
                remoteValues ??= await this.remotePartValues(remoteData, encrypted)
                value = remoteValues[part.key]
            }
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

    /** The remote copies of the parts; encrypted ones only for an encrypted upload, which won't send them in plaintext */
    private async remotePartValues (remoteData: any, encrypted: boolean): Promise<Record<string, unknown>> {
        const stored = remoteData?.[ENCRYPTED_PARTS_KEY] as StoredVault|undefined
        if (stored) {
            if (!encrypted) {
                return {}
            }
            try {
                return (await this.vault.decrypt(stored)).config ?? {}
            } catch (error) {
                // Another passphrase or a cancelled unlock: the upload goes on without them
                this.logger.warn('Could not decrypt the synced parts, leaving them out:', error)
                return {}
            }
        }
        return isPlainObject(remoteData) ? remoteData : {}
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
        if (!this.localDocument) {
            // Unencrypted, the store is what the file holds; encrypted, the file holds the ciphertext that syncs
            const content = this.config.store.encrypted ? await this.platform.loadConfig() : this.config.readRaw()
            this.localDocument = yaml.load(content) ?? {}
            delete this.localDocument.configSync
        }
        return structuredClone(this.localDocument)
    }

    private async writeConfigDataFromSync (data: any) {
        await this.applyRemote(async () => {
            await this.platform.saveConfig(serializeConfig(data))
            await this.config.load()
            await this.config.save()
        })
        this.localDocument = null
    }

    private async writePart (part: ConfigSyncPartProvider, value: unknown): Promise<void> {
        await this.applyRemote(() => part.write(value)).catch(error => this.logger.error(`Could not apply the synced ${part.key}:`, error))
    }

    /** Sync's own writes: what they change came from the server or goes up with this sync */
    private async applyRemote (fn: () => Promise<void>): Promise<void> {
        this.applyingRemote = true
        try {
            await fn()
        } finally {
            this.applyingRemote = false
        }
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

    private async autoSync () {
        while (true) {
            try {
                const { host, configID } = this.config.store.configSync
                if (host && configID) {
                    // Picks up a token another window set or cleared
                    await this.refreshToken()
                }
                if (this.isEnabled() && this.config.store.configSync.auto) {
                    const cfg = await this.getConfig(this.config.store.configSync.configID)
                    if (new Date(cfg.modified_at) > this.lastRemoteChange) {
                        this.logger.info('Remote config changed, downloading')
                        this.download().catch(() => null)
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
