import type { Change } from '../syncDiff'

/** A number on a Tabby Web server, the file name on a WebDAV server */
export type ConfigID = number|string

export interface Config {
    id: ConfigID
    name: string
    content: string
    last_used_with_version: string|null
    created_at: string
    /** Also the revision for `X-Tabby-Expected-Revision`, so kept as the server wrote it */
    modified_at: string
    /** The revision where `modified_at` isn't one: a WebDAV file's ETag. Empty when the server didn't say */
    revision?: string
    /** `content` isn't a config, such as a half-written file: merging it would delete the local settings */
    unreadable?: boolean
}

/** A non-2xx answer from the sync server */
export class ConfigSyncHTTPError extends Error {
    constructor (message: string, readonly status: number) {
        super(message)
    }
}

/** What `updateConfig` expects back to know nobody wrote in between */
export function configRevision (config: Config): string {
    return config.revision ?? config.modified_at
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

/** Where configs sync to. The configs are the server's own, named by `configSync.configID` */
export interface ConfigSyncTarget {
    /** The server and account now set, for telling one sync from another; empty without one */
    location: () => string

    /** The secret for `location()`: a sync token or a password */
    getToken: () => string|null
    /** Empty clears it */
    setToken: (token: string|null) => Promise<void>
    /** At startup: reads the secret, and moves one kept elsewhere to the keychain */
    migrateToken: () => Promise<void>
    refreshToken: () => Promise<void>
    /** Reads the secret again, as after the server changes */
    reloadToken: () => Promise<string|null>

    /** Rejects when the server can't be used with this secret */
    getUser: () => Promise<any>
    getConfigs: () => Promise<Config[]>
    getConfig: (id: ConfigID) => Promise<Config>
    /** Rejects with a 412 `ConfigSyncHTTPError` when the config isn't at `expectedRevision` */
    updateConfig: (id: ConfigID, data: Partial<Config>, expectedRevision?: string) => Promise<Config>
    /** Applies the changes to the config as the server holds it now */
    updateSettings: (id: ConfigID, changes: Change[]) => Promise<Config>
    createNewConfig: (name: string) => Promise<Config>
    deleteConfig: (id: ConfigID) => Promise<any>
}
