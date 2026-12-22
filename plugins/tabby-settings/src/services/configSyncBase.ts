import * as yaml from 'js-yaml'
import { Backend, Logger, serializeConfig } from 'tabby-core'
import { isPlainObject } from '../syncDiff'
import type { ConfigID } from './configSyncTarget'

/** The synced document as of the last sync, in the config directory, for three-way merges across restarts */
export const SYNC_BASE_FILE = 'config.sync-base.yaml'

interface SyncBase {
    host: string
    configID: ConfigID
    document: any
}

function joinPath (dir: string, name: string): string {
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
    return dir.endsWith(sep) ? dir + name : dir + sep + name
}

/** The sync base, kept in `SYNC_BASE_FILE` and shared with the other windows that write it too */
export class SyncBaseStore {
    /** The base in use; with a config directory, read again whenever other windows changed its file */
    private base: SyncBase|null = null
    /** The base file as last read or written, while its mtime and size stay the same */
    private baseFile: { mtime: number, size: number, base: SyncBase|null }|null = null

    /** `backend` is read on each call: tests swap its `fs` after boot; `configDir` is empty without one */
    constructor (private backend: Backend, private configDir: () => Promise<string>, private logger: Logger) { }

    private async path (): Promise<string|null> {
        // Without a config directory (the browser build) the base lives for the session
        const dir = await this.configDir()
        return dir ? joinPath(dir, SYNC_BASE_FILE) : null
    }

    /** The base for `host` and `configID`, if there is one */
    async load (host: string, configID: ConfigID): Promise<any|null> {
        const path = await this.path()
        if (path) {
            this.base = await this.readFile(path)
        }
        const base = this.base
        return base && base.host === host && base.configID === configID ? base.document : null
    }

    /** Parsed again only when its mtime or size changes: other windows write it too */
    private async readFile (path: string): Promise<SyncBase|null> {
        let stat: { mtime: number, size: number }
        try {
            stat = await this.backend.fs.stat(path)
        } catch {
            this.baseFile = null
            return null
        }
        if (this.baseFile && this.baseFile.mtime === stat.mtime && this.baseFile.size === stat.size) {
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

    /** `null` removes it */
    async save (host: string, configID: ConfigID, document: any|null): Promise<void> {
        this.base = document ? { host, configID, document } : null
        const path = await this.path()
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

    /** Drops the base held in memory, before `save(null)` gets to the file */
    forget (): void {
        this.base = null
    }
}
