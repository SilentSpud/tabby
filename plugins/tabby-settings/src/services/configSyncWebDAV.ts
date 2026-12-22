import * as yaml from 'js-yaml'
import { Backend, ConfigService, type HttpResponse, Logger, serializeConfig } from 'tabby-core'
import { type Change, applyChanges, deepEqual, isPlainObject } from '../syncDiff'
import { KeychainSecret, keychainAccount } from './configSyncKeychain'
import { type Config, type ConfigID, ConfigSyncHTTPError, type ConfigSyncTarget, isAllowedSyncHost } from './configSyncTarget'

const CONFIG_FILE = /\.ya?ml$/i
/** Per-setting uploads read, change and write: tries before giving up on a file others keep writing */
const WRITE_ATTEMPTS = 5
/** Apache calls an ETag weak while the file is under a second old, and `If-Match` takes no weak ones */
const WEAK_ETAG_WAIT_MS = 1100

const LIST_PROPERTIES = '<?xml version="1.0" encoding="utf-8"?>' +
    '<propfind xmlns="DAV:"><prop><resourcetype/><getlastmodified/><getetag/></prop></propfind>'

function parseAddress (value: string|null|undefined): URL|null {
    const address = (value ?? '').trim()
    try {
        const url = new URL(address.includes('://') ? address : `https://${address}`)
        return /^https?:$/.test(url.protocol) ? url : null
    } catch {
        return null
    }
}

/** The folder's address with a trailing slash, without credentials, query or fragment; empty if it isn't one */
export function normalizeWebDAVURL (value: string|null|undefined): string {
    const url = parseAddress(value)
    return url ? url.origin + url.pathname.replace(/\/*$/, '/') : ''
}

/** Credentials typed into the address, which must not be saved with it */
export function webDAVCredentials (value: string): { username: string, password: string } {
    const decode = (part = '') => {
        try {
            return decodeURIComponent(part)
        } catch {
            return part
        }
    }
    const url = parseAddress(value)
    return { username: decode(url?.username), password: decode(url?.password) }
}

export async function webDAVPasswordAccount (url: string, username: string, configDir: string): Promise<string> {
    return keychainAccount('webdav', [normalizeWebDAVURL(url), username, configDir])
}

/** Thrown for a new config whose file is already there */
export class ConfigExistsError extends Error { }

function basicAuth (username: string, password: string): string {
    return 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(`${username}:${password}`)))
}

function isWeak (etag: string): boolean {
    return etag.startsWith('W/')
}

/** Weak and strong forms of an ETag name the same revision */
function etagRevision (etag: string|null|undefined): string {
    return (etag ?? '').trim().replace(/^W\//, '')
}

function isoDate (value: string|null|undefined): string {
    const date = new Date(value ?? '')
    return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

function parseConfig (content: string): Record<string, unknown>|null {
    try {
        const document = yaml.load(content)
        return isPlainObject(document) ? document : null
    } catch {
        return null
    }
}

function fileName (configName: string): string {
    // Reserved on some server's file system, or a path
    // eslint-disable-next-line no-control-regex
    const name = configName.replace(/[\u0000-\u001f\\/:*?"<>|]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '')
    return `${name || 'config'}.yaml`
}

/** The settings a request goes out with, read once per operation: they can change while it runs */
interface Connection {
    folder: string
    authorization: string
}

interface StoredFile {
    etag: string
    content: string
    modified: string
}

export interface ConfigSyncWebDAVOptions {
    config: ConfigService
    backend: Backend
    logger: Logger
    available: () => boolean
    /** Empty without one */
    configDir: () => Promise<string>
    /** The keychain refused the password, so it is forgotten on exit */
    keychainUnavailable: () => void
}

/** Configs as YAML files in a WebDAV folder; a file's ETag is its revision */
export class ConfigSyncWebDAV implements ConfigSyncTarget {
    private keychainPassword: KeychainSecret
    /** Where the keychain can't keep it: never in the config, unlike the sync token */
    private sessionPassword: { owner: string, password: string }|null = null
    /** The file last read, to poll it with `If-None-Match` */
    private lastRead: { url: string, authorization: string, file: StoredFile }|null = null

    constructor (private options: ConfigSyncWebDAVOptions) {
        this.keychainPassword = new KeychainSecret({
            backend: options.backend,
            logger: options.logger,
            label: 'WebDAV password',
            available: options.available,
            owner: () => this.location(),
            account: async () => webDAVPasswordAccount(this.settings.url, this.settings.username ?? '', await options.configDir()),
        })
    }

    private get settings (): { url: string, username: string } {
        return this.options.config.store.configSync.webdav
    }

    private get logger (): Logger {
        return this.options.logger
    }

    location (): string {
        const url = normalizeWebDAVURL(this.settings.url)
        return url && this.settings.username ? `webdav:${this.settings.username}@${url}` : ''
    }

    getToken (): string|null {
        const owner = this.location()
        if (!owner) {
            return null
        }
        return (this.sessionPassword?.owner === owner ? this.sessionPassword.password : this.keychainPassword.get()) || null
    }

    async setToken (password: string|null): Promise<void> {
        this.sessionPassword = null
        const owner = this.location()
        if (!owner || !this.options.available()) {
            return
        }
        try {
            await this.keychainPassword.store(password || null)
        } catch (error) {
            this.logger.error('Could not store the WebDAV password in the system keychain:', error)
            this.keychainPassword.forget()
            this.sessionPassword = password ? { owner, password } : null
            this.options.keychainUnavailable()
        }
        // Its change event drops the sync base made with the old password
        await this.options.config.save()
    }

    async migrateToken (): Promise<void> {
        await this.refreshToken(true)
    }

    async refreshToken (force = false): Promise<void> {
        return this.keychainPassword.refresh(force)
    }

    async reloadToken (): Promise<string|null> {
        await this.refreshToken(true)
        return this.getToken()
    }

    async getUser (): Promise<void> {
        await this.propfind(this.connect(), '0')
    }

    async getConfigs (): Promise<Config[]> {
        const connection = this.connect()
        const configs: Config[] = []
        for (const entry of (await this.propfind(connection, '1')).getElementsByTagNameNS('DAV:', 'response')) {
            const property = (name: string) => entry.getElementsByTagNameNS('DAV:', name)[0]?.textContent
            const href = property('href')
            if (!href || entry.getElementsByTagNameNS('DAV:', 'collection').length) {
                continue
            }
            let id: string
            try {
                id = decodeURIComponent(new URL(href.trim(), connection.folder).pathname.split('/').pop()!)
            } catch {
                continue
            }
            if (!this.isConfigFile(id)) {
                continue
            }
            configs.push(this.toConfig(id, {
                etag: property('getetag') ?? '',
                content: '',
                modified: property('getlastmodified') ?? '',
            }))
        }
        return configs.sort((a, b) => a.name.localeCompare(b.name))
    }

    async getConfig (id: ConfigID): Promise<Config> {
        const file = await this.read(this.connect(), id)
        return { ...this.toConfig(id, file), unreadable: !parseConfig(file.content) }
    }

    async updateConfig (id: ConfigID, data: Partial<Config>, expectedRevision?: string): Promise<Config> {
        const connection = this.connect()
        const current = await this.read(connection, id)
        // Checked here too: some servers ignore `If-Match`
        if (expectedRevision && etagRevision(current.etag) !== expectedRevision) {
            throw new ConfigSyncHTTPError(`${id} changed since the last sync`, 412)
        }
        return this.toConfig(id, await this.overwrite(connection, id, current, data.content ?? ''))
    }

    async updateSettings (id: ConfigID, changes: Change[]): Promise<Config> {
        const connection = this.connect()
        for (let attempt = 1; ; attempt++) {
            const current = await this.read(connection, id)
            const document = parseConfig(current.content)
            if (!document || document.encrypted) {
                // As Tabby Web answers: only a whole document will do
                throw new ConfigSyncHTTPError(`${id} can't be changed setting by setting`, 409)
            }
            const changed = applyChanges(document, changes)
            if (deepEqual(document, changed)) {
                return this.toConfig(id, current)
            }
            try {
                return this.toConfig(id, await this.overwrite(connection, id, current, serializeConfig(changed)))
            } catch (error) {
                if (!(error instanceof ConfigSyncHTTPError) || error.status !== 412 || attempt >= WRITE_ATTEMPTS) {
                    throw error
                }
                this.logger.debug('The synced file changed meanwhile, trying again')
            }
        }
    }

    async createNewConfig (name: string): Promise<Config> {
        const connection = this.connect()
        const id = fileName(name)
        const exists = () => new ConfigExistsError(`${id} already exists`)
        // Checked here too: some servers ignore `If-None-Match`
        if (await this.exists(connection, id)) {
            throw exists()
        }
        try {
            return this.toConfig(id, await this.write(connection, id, '{}\n', { 'If-None-Match': '*' }))
        } catch (error) {
            throw error instanceof ConfigSyncHTTPError && error.status === 412 ? exists() : error
        }
    }

    async deleteConfig (id: ConfigID): Promise<void> {
        const connection = this.connect()
        await this.request(connection, 'DELETE', this.fileURL(connection, id))
    }

    private toConfig (id: ConfigID, file: StoredFile): Config {
        return {
            id,
            name: String(id).replace(CONFIG_FILE, ''),
            content: file.content,
            last_used_with_version: null,
            created_at: '',
            modified_at: isoDate(file.modified),
            revision: etagRevision(file.etag),
        }
    }

    private isConfigFile (id: ConfigID): boolean {
        return typeof id === 'string' && CONFIG_FILE.test(id) && !/[\\/]/.test(id)
    }

    private connect (): Connection {
        const { url, username } = this.settings
        const folder = normalizeWebDAVURL(url)
        // Same rule as for a sync server: a synced config can define commands that run here
        if (!folder || !isAllowedSyncHost(new URL(folder).origin)) {
            throw new Error('The WebDAV address must use HTTPS')
        }
        const password = this.getToken()
        if (!username || !password) {
            throw new Error('WebDAV needs a user name and a password')
        }
        return { folder, authorization: basicAuth(username, password) }
    }

    private fileURL (connection: Connection, id: ConfigID): string {
        if (!this.isConfigFile(id)) {
            throw new Error('Not a config file in the WebDAV folder')
        }
        return connection.folder + encodeURIComponent(id)
    }

    private async exists (connection: Connection, id: ConfigID): Promise<boolean> {
        try {
            await this.request(connection, 'GET', this.fileURL(connection, id))
            return true
        } catch (error) {
            if (error instanceof ConfigSyncHTTPError && error.status === 404) {
                return false
            }
            throw error
        }
    }

    private async read (connection: Connection, id: ConfigID): Promise<StoredFile> {
        const url = this.fileURL(connection, id)
        const { authorization } = connection
        const known = this.lastRead?.url === url && this.lastRead.authorization === authorization ? this.lastRead.file : null
        const response = await this.request(connection, 'GET', url, known ? { headers: { 'If-None-Match': known.etag } } : {})
        if (response.status === 304 && known) {
            // Its ETag may have turned strong since
            const etag = response.headers.etag
            if (etag && etagRevision(etag) === etagRevision(known.etag)) {
                known.etag = etag
            }
            return { ...known }
        }
        const file = { etag: response.headers.etag ?? '', content: response.body, modified: response.headers['last-modified'] ?? '' }
        if (!etagRevision(file.etag)) {
            throw new Error('The WebDAV server sends no ETag, so changes from other machines can\'t be told apart')
        }
        this.lastRead = { url, authorization, file }
        return { ...file }
    }

    /** Replaces the file only if it's still `current` */
    private async overwrite (connection: Connection, id: ConfigID, current: StoredFile, content: string): Promise<StoredFile> {
        let { etag } = current
        if (isWeak(etag)) {
            await new Promise(resolve => setTimeout(resolve, WEAK_ETAG_WAIT_MS))
            this.lastRead = null
            etag = (await this.read(connection, id)).etag
            if (etagRevision(etag) !== etagRevision(current.etag)) {
                throw new ConfigSyncHTTPError(`${id} changed since the last sync`, 412)
            }
            if (isWeak(etag)) {
                throw new Error('The WebDAV server sends only weak ETags, so another machine\'s changes could be overwritten')
            }
        }
        return this.write(connection, id, content, { 'If-Match': etag })
    }

    private async write (connection: Connection, id: ConfigID, content: string, condition: Record<string, string>): Promise<StoredFile> {
        // A file rewritten within its ETag's resolution can keep the ETag
        this.lastRead = null
        const response = await this.request(connection, 'PUT', this.fileURL(connection, id), {
            headers: { 'Content-Type': 'application/yaml; charset=utf-8', ...condition },
            body: content,
        })
        // Only a strong ETag on 201 or 204: a redirected PUT ends as a GET, whose 200 has the old file's
        const { etag } = response.headers
        if (etag && !isWeak(etag) && response.status !== 200) {
            const file = { etag, content, modified: response.headers['last-modified'] ?? new Date().toISOString() }
            this.lastRead = { url: this.fileURL(connection, id), authorization: connection.authorization, file }
            return { ...file }
        }
        const stored = await this.read(connection, id)
        if (stored.content !== content) {
            if (etagRevision(stored.etag) === etagRevision(condition['If-Match'])) {
                throw new Error('The WebDAV server did not store the file')
            }
            // Another machine wrote right after
            throw new ConfigSyncHTTPError(`${id} changed since it was uploaded`, 412)
        }
        return stored
    }

    private async propfind (connection: Connection, depth: '0'|'1'): Promise<Document> {
        const response = await this.request(connection, 'PROPFIND', connection.folder, {
            headers: { 'Depth': depth, 'Content-Type': 'application/xml; charset=utf-8' },
            body: LIST_PROPERTIES,
        })
        const document = new DOMParser().parseFromString(response.body, 'application/xml')
        const root = document.documentElement
        if (response.status !== 207 || root.namespaceURI !== 'DAV:' || root.localName !== 'multistatus') {
            throw new Error('The address is not a WebDAV folder')
        }
        if (depth === '0' && !document.getElementsByTagNameNS('DAV:', 'collection').length) {
            throw new Error('The address is not a WebDAV folder')
        }
        return document
    }

    private async request (
        connection: Connection,
        method: string,
        url: string,
        { headers, body }: { headers?: Record<string, string>, body?: string } = {},
    ): Promise<HttpResponse> {
        // Not the payload: it is the whole config (the log file is plain text on disk)
        this.logger.debug(`${method} ${url}`)
        const response = await this.options.backend.http.request({
            method,
            url,
            headers: { Authorization: connection.authorization, ...headers },
            body,
        })
        if ((response.status < 200 || response.status >= 300) && response.status !== 304) {
            throw new ConfigSyncHTTPError(`${method} ${url} failed: ${response.status} ${response.statusText}`, response.status)
        }
        return response
    }
}
