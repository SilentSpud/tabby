import * as yaml from 'js-yaml'
import { lastValueFrom, merge } from 'rxjs'
import {
    Backend, Inject, Injectable, ConfigService, HostAppService, Logger, LogService, NotificationsService, Optional, Platform, PlatformService,
    StoredVault, TranslateService, VaultService, serializeConfig,
} from 'tabby-core'
import { ConfigSyncPartProvider } from '../api'
import { ConfigSyncApi } from './configSyncApi'
import { SyncBaseStore } from './configSyncBase'
import {
    ENCRYPTED_PARTS_KEY, type OpenedDocument, canMergeWhole, changedElsewhere, hasLocalChanges, isRevisionConflict, keepUnsyncedParts,
    localChanges, mergeDocuments, mergeOpened, openEncrypted, parseDocument, perSettingBase, perSettingRefusal,
} from './configSyncStrategy'
import { type Config, type ConfigID, type ConfigSyncHTTPError, type ConfigSyncTarget, configRevision } from './configSyncTarget'
import { ConfigSyncWebDAV, normalizeWebDAVURL, webDAVCredentials } from './configSyncWebDAV'
import { type Change, deepEqual, isPlainObject } from '../syncDiff'

export { type Config, ConfigSyncHTTPError, isAllowedSyncHost, syncTokenAccount } from './configSyncApi'
export { ConfigExistsError } from './configSyncWebDAV'

export type ConfigSyncTargetType = 'tabby-web'|'webdav'

/** Saves within this of each other go up as one */
const UPLOAD_DEBOUNCE_MS = 1000

/** Keeps the config in sync with a Tabby Web or WebDAV server */
@Injectable({ providedIn: 'root' })
export class ConfigSyncService {
    /** Data kept outside config.yaml that syncs with it */
    readonly parts: ConfigSyncPartProvider[]
    private logger: Logger
    private lastRemoteChange = new Date(0)
    /** The remote revision the local config was last synced with */
    private revision: { id: ConfigID, at: string }|null = null
    /** The remote revision last looked at, where revisions have no order (`Config.revision`) */
    private lastRemoteRevision = ''
    private bases: SyncBaseStore
    /** Hosts without per-setting sync (older or upstream servers), this session */
    private wholeDocumentHosts = new Set<string>()
    /** Syncs run one at a time: each one's base is the one the previous left */
    private queue: Promise<unknown> = Promise.resolve()
    /** The sync settings the base was made under: it holds the synced settings in plaintext, so it goes when they change. Null until startup read the token */
    private baseOwner: string|null = null
    private targets: Record<ConfigSyncTargetType, ConfigSyncTarget>
    private configDir: Promise<string>|null = null
    private autoUploadTimer: ReturnType<typeof setTimeout>|null = null
    /** An auto upload waits in the queue, and will see every change made until it starts */
    private autoUploadQueued = false
    /** Set while sync writes the config or a part, whose change events are no local edit to upload */
    private applyingRemote = false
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
        const common = {
            config, backend,
            logger: this.logger,
            available: () => this.isAvailable(),
            configDir: () => this.getConfigDir(),
        }
        this.targets = {
            'tabby-web': new ConfigSyncApi({
                ...common,
                platform,
                keychainUnavailable: () => this.notifications.error(this.translate.instant('The system keychain is unavailable, so the sync token is kept in the config file')),
            }),
            webdav: new ConfigSyncWebDAV({
                ...common,
                keychainUnavailable: () => this.notifications.error(this.translate.instant('The system keychain is unavailable, so the WebDAV password is kept only until Tabby closes')),
            }),
        }
        this.bases = new SyncBaseStore(backend, () => this.getConfigDir(), this.logger)
        lastValueFrom(config.ready$).then(() => {
            this.enqueue(async () => {
                // Owner taken after it: taking the token out of the config is no change to sync
                await this.api.migrateToken().catch(error => this.logger.warn('Could not move the sync token to the system keychain:', error))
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

    private get api (): ConfigSyncTarget {
        return this.targets[this.getTarget()]
    }

    /** The kind of server chosen in the config */
    getTarget (): ConfigSyncTargetType {
        return this.config.store.configSync.target === 'webdav' ? 'webdav' : 'tabby-web'
    }

    /** Switches the kind of server and deselects the synced config */
    async setTarget (target: ConfigSyncTargetType): Promise<void> {
        this.config.store.configSync.target = target
        await this.forgetConfig()
    }

    /** Resolves the password when the address held one: it must not get into the config */
    async setWebDAVServer (address: string, username: string): Promise<string|null> {
        const typed = webDAVCredentials(address)
        const { webdav } = this.config.store.configSync
        const before = this.targets.webdav.location()
        webdav.url = normalizeWebDAVURL(address) || null
        webdav.username = typed.username || username || null
        if (this.targets.webdav.location() === before) {
            await this.config.save()
        } else {
            await this.forgetConfig()
        }
        return typed.password || null
    }

    /** Another server may hold a config by the same id, which must not replace the local one unasked */
    private async forgetConfig (): Promise<void> {
        this.config.store.configSync.configID = null
        this.revision = null
        await this.config.save()
    }

    /** Drops the base once the sync settings it was made under change */
    private checkBaseOwner (): void {
        if (this.baseOwner === null) {
            return
        }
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
                if (this.api.location() && this.config.store.configSync.configID) {
                    // Another window may have set or cleared it
                    await this.api.refreshToken()
                    this.checkBaseOwner()
                }
                if (this.isEnabled() && this.config.store.configSync.auto) {
                    await this.doUpload()
                }
            }).catch(() => null)
        }, UPLOAD_DEBOUNCE_MS)
    }

    /** False in Tabby Web, true elsewhere */
    isAvailable (): boolean {
        return this.hostApp.platform !== Platform.Web
    }

    /** Whether a server, a token and a config to sync with are all set */
    isEnabled (): boolean {
        return this.isAvailable() &&
            !!this.api.location() &&
            !!this.getToken() &&
            !!this.config.store.configSync.configID
    }

    /** The sync token or WebDAV password of the current server */
    getToken (): string|null {
        return this.api.getToken()
    }

    /** Stores the sync token or WebDAV password in the system keychain, a token in the config where that fails; empty clears it */
    async setToken (token: string|null): Promise<void> {
        return this.api.setToken(token)
    }

    /** Reads the token or password for the server now set, as after it changes */
    async reloadToken (): Promise<string|null> {
        return this.api.reloadToken()
    }

    /** Empty without one */
    private getConfigDir (): Promise<string> {
        this.configDir ??= this.backend.config.dir().catch(() => '')
        return this.configDir
    }

    /** The configs stored on the server */
    async getConfigs (): Promise<Config[]> {
        return this.api.getConfigs()
    }

    /** Fetches one config, content included */
    async getConfig (id: ConfigID): Promise<Config> {
        return this.api.getConfig(id)
    }

    /** With `expectedRevision`, a server that supports it refuses the write with 412 if the config changed since */
    async updateConfig (id: ConfigID, data: Partial<Config>, expectedRevision?: string): Promise<Config> {
        return this.api.updateConfig(id, data, expectedRevision)
    }

    /** Per-setting changes, merged by the server into whatever the config holds now */
    async updateSettings (id: ConfigID, changes: Change[]): Promise<Config> {
        return this.api.updateSettings(id, changes)
    }

    /** Rejects when the server can't be used with the current token or password */
    async getUser (): Promise<any> {
        return this.api.getUser()
    }

    /** Creates a new config on the server */
    async createNewConfig (name: string): Promise<Config> {
        return this.api.createNewConfig(name)
    }

    /** Deletes a config from the server; `delete()` does the same and logs it */
    async deleteConfig (id: ConfigID): Promise<any> {
        return this.api.deleteConfig(id)
    }

    /** Selects the config to sync with and saves the choice; nothing is transferred yet */
    setConfig (config: Config): void {
        this.config.store.configSync.configID = config.id
        // Its base is cleared below, in order with the syncs that follow
        this.baseOwner = this.currentBaseOwner()
        this.config.save()
        this.markSeen(config)
        // Without a revision, an upload expects the one it reads
        this.revision = configRevision(config) ? { id: config.id, at: configRevision(config) } : null
        // Picking a config means overwriting one side: the next sync is a whole document
        this.bases.forget()
        this.enqueue(() => this.saveBase(null))
    }

    /** Resolves false when the remote copy changed meanwhile and was downloaded instead */
    async upload (): Promise<boolean> {
        return this.enqueue(() => this.doUpload())
    }

    /** Applies the synced config locally, merging local changes where it can; no-op unless sync is enabled */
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
            if (config.unreadable) {
                throw new Error('The synced file is not a config')
            }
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
            await this.commit(config, remote)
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
        if (this.wholeDocumentHosts.has(this.api.location())) {
            return null
        }
        return perSettingBase(await this.loadBase())
    }

    /**
     * Sends what changed locally since `base`. Resolves false when only a whole document will do (an older
     * server, an encrypted remote copy); the remote changes that arrive with the answer are merged in.
     */
    private async uploadChanges (id: ConfigID, base: any, data: any): Promise<boolean> {
        const changes = localChanges(base, data)
        if (!changes.length) {
            return true
        }
        let result: Config
        try {
            result = await this.updateSettings(id, changes)
        } catch (error) {
            const refusal = perSettingRefusal(error)
            if (!refusal) {
                this.logger.error('Upload failed:', error)
                throw error
            }
            if (refusal === 'endpoint') {
                // A missing config is a 404 too, and that one is no reason to switch
                await this.getConfig(id)
                this.wholeDocumentHosts.add(this.api.location())
            }
            this.logger.info(`Per-setting sync refused (${(error as ConfigSyncHTTPError).status}), uploading the whole config`)
            return false
        }
        const remote = parseDocument(result.content)
        const expected = changedElsewhere(base, changes, remote)
        if (expected) {
            await this.mergeIntoLocal(expected, await this.readLocalDocument(expected), remote)
        }
        await this.commit(result, remote)
        this.logger.debug(`Uploaded ${changes.length} setting change(s)`)
        return true
    }

    /** The local document as it would be uploaded, with the parts that don't sync here as in `remoteData` */
    private async readLocalDocument (remoteData: any): Promise<any> {
        const data = await this.readConfigDataForSync()
        keepUnsyncedParts(data, remoteData, this.config.store.configSync.parts)
        await this.addPartsForUpload(data, remoteData)
        return data
    }

    /** Merges what `remote` changed since `base` into the local config and the parts */
    private async mergeIntoLocal (base: any, local: any, remote: any): Promise<void> {
        const parts = await this.vault.runExclusive(async () => {
            await this.flushConfig()
            const current = await this.readConfigDataForSync()
            if (current.encrypted) {
                throw new Error('The config was encrypted during the sync')
            }
            keepUnsyncedParts(current, local, this.config.store.configSync.parts)
            for (const { key } of this.parts) {
                if (key in local) {
                    current[key] = local[key]
                }
            }
            if (!deepEqual(current, local)) {
                // Changed since `local` was read; its own change event may have come during a sync write
                this.scheduleAutoUpload()
            }
            const merged = mergeDocuments(base, current, remote)
            if (!merged) {
                return []
            }
            const downloaded = await this.takePartsFromDownload(merged)
            const localData = yaml.load(this.config.readRaw()) as any
            merged.configSync = localData.configSync
            keepUnsyncedParts(merged, localData, this.config.store.configSync.parts)
            await this.writeConfigDataFromSync(merged)
            return downloaded
        })
        for (const [part, value] of parts) {
            if (!deepEqual(value, local[part.key])) {
                await this.writePart(part, value)
            }
        }
    }

    /** `merged`: the local config already holds the remote changes that made the last try fail */
    private async uploadWhole (id: ConfigID, merged = false): Promise<boolean> {
        try {
            const data = await this.readConfigDataForSync()
            const remote = await this.getConfig(id)
            const remoteData = remote.unreadable ? {} : parseDocument(remote.content)
            keepUnsyncedParts(data, remoteData, this.config.store.configSync.parts)
            await this.addPartsForUpload(data, remoteData)
            const content = serializeConfig(data)
            // Unknown after a restart: the revision just read still guards against a write in between
            const expected = this.revision && this.revision.id === id ? this.revision.at : configRevision(remote)
            const result = await this.updateConfig(id, {
                content,
                last_used_with_version: this.platform.getAppVersion(),
            }, expected)
            await this.commit(result, parseDocument(result.content))
            this.logger.debug('Config uploaded')
            return true
        } catch (error) {
            if (!isRevisionConflict(error)) {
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
        if (config.unreadable) {
            return null
        }
        const remote = parseDocument(config.content)
        const base = await this.loadBase()
        const local = await this.readConfigDataForSync()
        if (!canMergeWhole(base, local, remote)) {
            return null
        }
        let pending: boolean
        if (remote.encrypted) {
            await this.addPartsForUpload(local, remote)
            let opened: OpenedDocument[]
            try {
                const decrypt = (stored: StoredVault) => this.vault.decrypt(stored)
                opened = [await openEncrypted(base, decrypt), await openEncrypted(local, decrypt), await openEncrypted(remote, decrypt)]
            } catch (error) {
                // Encrypted with another passphrase
                this.logger.warn('Could not decrypt the synced config to merge it:', error)
                return null
            }
            const result = await this.mergeEncrypted(base, remote, opened)
            if (result === null) {
                return null
            }
            pending = result
        } else {
            await this.mergeIntoLocal(base, await this.readLocalDocument(base), remote)
            pending = hasLocalChanges(remote, await this.readLocalDocument(remote))
        }
        await this.commit(config, remote)
        return pending
    }

    /**
     * Writes what the remote side changed since the base into the local config, vault and parts. Resolves whether
     * the remote side lacks something, or `null` if the local config can no longer be merged.
     */
    private async mergeEncrypted (baseData: any, remoteData: any, [base, { parts }, remote]: OpenedDocument[]): Promise<boolean|null> {
        const result = await this.vault.runExclusive(async () => {
            // Secrets saved since the documents were opened may still be on their way to the file
            await this.flushConfig()
            const localDocument = await this.readConfigDataForSync()
            if (!canMergeWhole(baseData, localDocument, remoteData)) {
                return null
            }
            const local = { ...await openEncrypted(localDocument, stored => this.vault.decrypt(stored)), parts }
            const opened = mergeOpened(base, local, remote)
            if (opened.vault) {
                const stored = await this.vault.encrypt(opened.vault)
                const localData = yaml.load(this.config.readRaw()) as any
                await this.writeConfigDataFromSync({ vault: stored, encrypted: true, configSync: localData.configSync })
            }
            return opened
        })
        if (!result) {
            return null
        }
        // Outside the exclusive step: a plugin's part may change the vault
        for (const part of this.parts) {
            if (result.vault && part.key in result.merged.parts && !deepEqual(result.merged.parts[part.key], parts[part.key])) {
                await this.writePart(part, result.merged.parts[part.key])
            }
        }
        return result.pending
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
            this.revision = { id: config.id, at: configRevision(config) }
            return this.uploadWhole(config.id, true)
        }
        if (response === 1) {
            await this.downloadWhole(config)
            this.notifications.info(t('The synced config was changed elsewhere and has been downloaded'))
        } else {
            // Not asked again until the remote copy changes or there is a local edit
            this.markSeen(config)
        }
        return false
    }

    private async downloadWhole (config: Config): Promise<void> {
        try {
            if (config.unreadable) {
                throw new Error('The synced file is not a config')
            }
            const data = yaml.load(config.content) as any
            const base = parseDocument(config.content)
            const parts = await this.takePartsFromDownload(data)

            if (data.encrypted && data.vault) {
                // Asks for its passphrase now rather than in the exclusive step; on failure, loading the config asks again
                await this.vault.decrypt(data.vault).catch(() => null)
            }

            await this.vault.runExclusive(async () => {
                if (!this.config.store.encrypted) {
                    // Saving an encrypted config could ask for the passphrase of the vault being replaced
                    await this.flushConfig()
                }
                const localData = yaml.load(this.config.readRaw()) as any
                data.configSync = localData.configSync

                if (!data.encrypted) {
                    keepUnsyncedParts(data, localData, this.config.store.configSync.parts)
                }

                // Before writing: an upload queued meanwhile must expect this revision
                const previous = this.revision
                this.revision = { id: config.id, at: configRevision(config) }
                this.markSeen(config)
                await this.writeConfigDataFromSync(data).catch(error => {
                    this.revision = previous
                    throw error
                })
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

    /** Both sides now hold this revision of `config`; `document` is what the next sync diffs against */
    private async commit (config: Config, document: any): Promise<void> {
        this.revision = { id: config.id, at: configRevision(config) }
        this.markSeen(config)
        await this.saveBase(document)
    }

    private markSeen (config: Config): void {
        this.lastRemoteChange = new Date(config.modified_at)
        this.lastRemoteRevision = config.revision ?? ''
    }

    private hasRemoteChanged (config: Config): boolean {
        return config.revision === undefined
            ? new Date(config.modified_at) > this.lastRemoteChange
            : config.revision !== this.lastRemoteRevision
    }

    /** The base for the current host and config, if there is one */
    private async loadBase (): Promise<any|null> {
        return this.bases.load(this.api.location(), this.config.store.configSync.configID)
    }

    private async saveBase (document: any|null): Promise<void> {
        await this.bases.save(this.api.location(), this.config.store.configSync.configID, document)
    }

    private currentBaseOwner (): string {
        const { configID } = this.config.store.configSync
        return JSON.stringify([this.isEnabled(), this.api.location(), this.getToken(), configID, !!this.config.store.encrypted])
    }

    /** A base left by a sync since turned off or moved, or a plaintext one under a config encrypted since */
    private async dropUnusableBase (): Promise<void> {
        const base = this.isEnabled() ? await this.loadBase() : null
        if (!base || this.config.store.encrypted && !base.encrypted) {
            await this.saveBase(null)
        }
    }

    /** `deleteConfig()` with the outcome logged */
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

    /** Saves the config after any save already under way, whose older content could land over what sync writes next */
    private async flushConfig (): Promise<void> {
        await this.applyRemote(() => this.config.save())
        this.localDocument = null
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

    private async autoSync () {
        while (true) {
            try {
                if (this.api.location() && this.config.store.configSync.configID) {
                    // Picks up a token another window set or cleared
                    await this.api.refreshToken()
                }
                if (this.isEnabled() && this.config.store.configSync.auto) {
                    const cfg = await this.getConfig(this.config.store.configSync.configID)
                    if (this.hasRemoteChanged(cfg)) {
                        this.logger.info('Remote config changed, downloading')
                        this.download().catch(() => null)
                        this.markSeen(cfg)
                    }
                }
            } catch (error) {
                this.logger.debug('Recovering from autoSync network error')
            }
            await new Promise(resolve => setTimeout(resolve, 60000))
        }
    }
}
