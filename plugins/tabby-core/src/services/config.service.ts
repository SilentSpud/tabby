import deepClone from 'clone-deep'
import { v4 as uuidv4 } from 'uuid'
import * as yaml from 'js-yaml'
import { Observable, Subject, AsyncSubject, lastValueFrom } from 'rxjs'
import { Injectable, Inject, Optional, PluginRegistry } from '../di'
import { TranslateService } from '../ui/i18n'
import { Version } from '../reactive'
import { ConfigProvider } from '../api/configProvider'
import { serializeConfig } from '../api/configSerialization'
import { PlatformService } from '../api/platform'
import { HostAppService } from '../api/hostApp'
import { BOOTSTRAP_DATA, type BootstrapData } from '../api/mainProcess'
import { Vault, VaultService } from './vault.service'
import { encryptedConfigEnvelope, pickShellSettings } from './shellSettings'
import { deepEqual, serializeFunction } from '../utils'
import { PartialProfileGroup, ProfileGroup } from '../api/profileProvider'
import deepmerge from 'deepmerge'

/** Deep merge in which arrays from the second argument replace those of the first. */
export const configMerge = (a, b) => deepmerge(a, b, { arrayMerge: (_d, s) => s })

const configMergeByDefault = (a, b) => deepmerge(a, b)

const LATEST_VERSION = 1

function isStructuralMember (v): v is AnyRec {
    return v instanceof Object && !(v instanceof Array) &&
        Object.keys(v).length > 0 && !v.__nonStructural
}

function isNonStructuralObjectMember (v): boolean {
    return v instanceof Object && (v instanceof Array || v.__nonStructural)
}

type AnyRec = Record<string, any>

interface LentDefault { copy: any, pristine: any, source: unknown }

/*
 * Array and `__nonStructural` defaults are handed out as copies that stay out of the stored
 * config until they are changed in place; storing them on read froze the defaults of the
 * moment into every profile that was ever connected (Eugeny/tabby#12009).
 */
const lentDefaults = new WeakMap<object, Map<PropertyKey, LentDefault>>()
/** Sections ConfigProxy added to the stored config; left out of the file while empty */
const createdSections = new WeakSet<object>()

function cloneDefault (value: any): any {
    const copy = deepClone(value)
    if (copy instanceof Object) {
        delete copy.__nonStructural
    }
    return copy
}

/** Stores the lent copies of `holder` that were changed in place since they were read */
function materializeLent (holder: AnyRec): void {
    const lent = lentDefaults.get(holder)
    for (const [key, entry] of lent ?? []) {
        if (holder[key as string] === undefined && !deepEqual(entry.copy, entry.pristine)) {
            holder[key as string] = entry.copy
        }
        if (holder[key as string] !== undefined) {
            lent!.delete(key)
        }
    }
}

function isEmptySection (value: unknown): boolean {
    if (!(value instanceof Object) || !createdSections.has(value)) {
        return false
    }
    materializeLent(value)
    return Object.values(value).every(v => v === undefined || isEmptySection(v))
}

/**
 * Plain copy of a stored config for writing out: changed lent defaults are stored first,
 * empty sections ConfigProxy added and undefined values are dropped.
 * @hidden
 */
export function plainConfig<T> (store: T): T {
    return JSON.parse(JSON.stringify(store, (_key, value) => {
        if (value instanceof Object) {
            if (isEmptySection(value)) {
                return undefined
            }
            materializeLent(value)
        }
        return value
    }) ?? '{}')
}

/**
 * Deletes the array and `__nonStructural` values of `stored` that equal their default, and
 * the sections that leaves empty. Returns whether anything was deleted.
 * @hidden
 */
export function dropStoredDefaults (stored: AnyRec, defaults: AnyRec): boolean {
    let changed = false
    for (const key in defaults) {
        const value = stored[key]
        if (isStructuralMember(defaults[key]) && isStructuralMember(value)) {
            if (dropStoredDefaults(value, defaults[key])) {
                changed = true
                if (!Object.keys(value).length) {
                    delete stored[key]
                }
            }
        } else if (isNonStructuralObjectMember(defaults[key]) && value !== undefined && deepEqual(value, cloneDefault(defaults[key]))) {
            delete stored[key]
            changed = true
        }
    }
    return changed
}

type IsRecord<T> = T extends object
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    ? (T extends Function ? false : true)
    : false

/** The shape of a config section seen through the config proxy. */
export type ProxifiedConfig<T extends AnyRec> = {
    [K in keyof T]:
    IsRecord<T[K]> extends true
        ? ProxifiedConfig<T[K]>   // structural -> nested proxy
        : T[K];                        // leaf -> original type
}

/** `T` with every setting present, as read through a proxy that fills in defaults. */
export type FullyDefined<T> = T extends object
    ? { [K in keyof T]-?: FullyDefined<T[K]> }
    : T

/**
 * Live view of the config: reads fall back to defaults, writes go to the
 * stored object (and drop values equal to the default). Array and
 * `__nonStructural` defaults are read as copies that are stored only once
 * changed in place, at the next read of the key or at `ConfigService.save()`.
 *
 * Reactive for Solid: reading a leaf inside a computation tracks that key and
 * the store-wide `epoch`; assigning a leaf re-runs readers of that key;
 * `ConfigService.save()`/`load()` bump `epoch`, which re-runs every reader
 * (this also covers in-place mutations such as `store.profiles.push(p)`
 * followed by `save()`).
 * @hidden
 */
export class ConfigProxy<T extends AnyRec> {
    constructor (real: Partial<T>, defaults: T, epoch: Version = new Version('config')) {
        const versions = new Map<keyof T, Version>()
        for (const key in defaults) {
            if (isStructuralMember(defaults[key])) {
                if (!real[key]) {
                    real[key] = {} as any
                    createdSections.add(real[key] as any)
                }
                const proxy = new ConfigProxy(real[key] as any, defaults[key], epoch)
                Object.defineProperty(
                    this,
                    key,
                    {
                        enumerable: true,
                        configurable: false,
                        get: () => proxy,
                    },
                )
            } else {
                const version = new Version(`config.${key}`)
                versions.set(key, version)
                Object.defineProperty(
                    this,
                    key,
                    {
                        enumerable: true,
                        configurable: false,
                        get: () => {
                            version.track()
                            epoch.track()
                            return this.__getValue(key)
                        },
                        set: (value) => {
                            this.__setValue(key, value)
                            version.bump()
                        },
                    },
                )
            }
        }

        this.__getValue = (key: keyof T) => {
            if (real[key] !== undefined) {
                return real[key]
            }
            if (!isNonStructuralObjectMember(defaults[key])) {
                return this.__getDefault(key)
            }
            let lent = lentDefaults.get(real)
            const entry = lent?.get(key)
            if (entry) {
                if (!deepEqual(entry.copy, entry.pristine)) {
                    // Changed in place (e.g. `profile.options.privateKeys.push()`): now a user value
                    real[key] = entry.copy
                    lent!.delete(key)
                    return entry.copy
                }
                if (entry.source === defaults[key]) {
                    return entry.copy
                }
            }
            if (!lent) {
                lent = new Map()
                lentDefaults.set(real, lent)
            }
            const copy = this.__getDefault(key)
            lent.set(key, { copy, pristine: this.__getDefault(key), source: defaults[key] })
            return copy
        }

        this.__getDefault = (key: keyof T) => {
            return cloneDefault(defaults[key])
        }

        this.__setDefaults = (newDefaults: T) => {
            for (const key in defaults) {
                if (isStructuralMember(defaults[key]) && isStructuralMember(newDefaults[key])) {
                    (this as any)[key].__setDefaults(newDefaults[key])
                }
            }
            defaults = newDefaults
        }

        this.__setValue = (key: keyof T, value: any) => {
            const lent = lentDefaults.get(real)
            const isDefault = deepEqual(value, this.__getDefault(key))
            if (lent?.get(key)?.copy !== value || !isDefault) {
                lent?.delete(key)
            }
            if (isDefault) {
                delete real[key]
            } else {
                real[key] = value
            }
        }

        this.__cleanup = () => {
            // Trigger removal of default values
            for (const key in defaults) {
                if (isStructuralMember(defaults[key])) {
                    (this as any)[key].__cleanup()
                } else {
                    const v = this.__getValue(key)
                    this.__setValue(key, v)
                }
            }
        }
    }

    __getValue (_key: keyof T): any { }
    __setValue (_key: keyof T, _value: any) { }
    __setDefaults (_defaults: T): void { }
    __getDefault (_key: keyof T): any { }
    __cleanup () { }
}

// export type ConfigProxy<T extends AnyRec> = ProxifiedConfig<T>

/** Loads, saves and serves the user's config file. */
@Injectable({ providedIn: 'root' })
export class ConfigService {
    /**
     * Contains the actual config values. Mutate it in place
     * (`config.store.terminal.fontSize = 14`) and call `save()`.
     * Reads inside Solid computations are reactive (see `ConfigProxy`).
     */
    get store (): any {
        this.epoch.track()
        return this._proxy
    }

    set store (value: any) {
        this._proxy = value
        this.epoch.bump()
    }

    /**
     * Whether an app restart is required due to recent changes (reactive)
     */
    get restartRequested (): boolean { this.restartVersion.track(); return this._restartRequested }
    set restartRequested (value: boolean) { this._restartRequested = value; this.restartVersion.bump() }
    private _restartRequested = false
    private restartVersion = new Version('config.restartRequested')

    /** Fires once when the config is loaded */
    get ready$ (): Observable<boolean> { return this.ready }

    private ready = new AsyncSubject<boolean>()
    private changed = new Subject<void>()
    private _store: any
    private _proxy: any
    /** Bumped on load/save/change; tracked by every config read */
    private epoch = new Version('config')
    private defaults: any
    /** Package name → short name of the third-party plugins, the only ones `pluginBlacklist` disables */
    private thirdPartyPlugins: Map<string, string>

    /** Emits after the config is saved or reloaded. */
    get changed$ (): Observable<void> { return this.changed }

    /** @hidden */
    private constructor (
        private hostApp: HostAppService,
        private platform: PlatformService,
        private vault: VaultService,
        private translate: TranslateService,
        @Inject(ConfigProvider) private configProviders: ConfigProvider[],
        @Optional() private pluginRegistry: PluginRegistry,
        @Optional() @Inject(BOOTSTRAP_DATA) bootstrapData?: BootstrapData,
    ) {
        this.thirdPartyPlugins = new Map((bootstrapData?.installedPlugins ?? []).filter(x => !x.isBuiltin).map(x => [x.packageName, x.name]))
        this.defaults = this.mergeDefaults()
        setTimeout(() => this.init())
        vault.contentChanged$.subscribe(() => {
            this.store.vault = vault.store
            this.save()
        })
        this.save = serializeFunction(this.save.bind(this))
    }

    /** Builds the defaults from all {@link ConfigProvider}s and their platform-specific parts. */
    mergeDefaults (): unknown {
        const providers = this.configProviders
        return providers.map(provider => {
            let defaults = provider.platformDefaults[this.hostApp.configPlatform] ?? {}
            defaults = configMerge(
                defaults,
                provider.platformDefaults[this.hostApp.platform] ?? {},
            )
            if (provider.defaults) {
                defaults = configMerge(provider.defaults, defaults)
            }
            return defaults
        }).reduce(configMergeByDefault)
    }

    /** A plain copy of the merged defaults. */
    getDefaults (): Record<string, any> {
        const cleanup = o => {
            if (o instanceof Array) {
                return o.map(cleanup)
            } else if (o instanceof Object) {
                const r = {}
                for (const k of Object.keys(o)) {
                    if (k !== '__nonStructural') {
                        r[k] = cleanup(o[k])
                    }
                }
                return r
            } else {
                return o
            }
        }
        return cleanup(this.defaults)
    }

    /** Reads the config file, decrypting and migrating it as needed, and replaces `store`. */
    async load (): Promise<void> {
        const content = await this.platform.loadConfig()
        if (content) {
            this._store = yaml.load(content)
        } else {
            this._store = { version: LATEST_VERSION }
        }
        const onDisk = this._store
        this._store = await this.maybeDecryptConfig(this._store)
        await this.refreshShellSettings(onDisk, this._store)
        this.migrate(this._store)
        this.store = new ConfigProxy(this._store, this.defaults, this.epoch)
        this.vault.setStore(this.store.vault)
    }

    /** Writes `store` to disk, encrypted if the vault is used for the config, and emits `changed$`. */
    async save (): Promise<void> {
        await lastValueFrom(this.ready$)
        if (!this._store) {
            throw new Error('Cannot save an empty store')
        }
        let cleanStore = plainConfig(this._store)
        cleanStore = await this.maybeEncryptConfig(cleanStore)
        this.epoch.bump()
        await this.platform.saveConfig(serializeConfig(cleanStore))
        this.emitChange()
    }

    /**
     * Reads config YAML as string
     */
    readRaw (): string {
        const cleanStore = plainConfig(this._store)
        return serializeConfig(cleanStore)
    }

    /**
     * Writes config YAML as string
     */
    async writeRaw (data: string): Promise<void> {
        this._store = yaml.load(data)
        await this.save()
        await this.load()
        this.emitChange()
    }

    /** Brings a config from an older or upstream version (an import's source) up to this one's format */
    migrateForeign (config: Record<string, any>): void {
        this.migrate(config)
    }

    /** Flags that a change only takes effect after a restart, for the UI to say so. */
    requestRestart (): void {
        this.restartRequested = true
    }

    /**
     * Filters a list of services to only include those provided
     * by plugins that are enabled
     *
     * @typeParam T - Base provider type
     */
    enabledServices<T extends object> (services: T[]|undefined): T[] {
        if (!services) {
            return []
        }
        return services.filter(service => {
            const pluginId = this.pluginRegistry?.pluginOf(service)
            if (!pluginId) {
                return true
            }
            const id = `${pluginId}:${service.constructor.name}`
            // Built-in plugins cannot be disabled; configs from before that may still list them
            const name = this.thirdPartyPlugins.get(pluginId)
            return !(name && this.store?.pluginBlacklist?.includes(name))
                && !this.store?.providerBlacklist?.includes(id)
        })
    }

    private async init () {
        await this.load()
        this.ready.next(true)
        this.ready.complete()

        this.hostApp.configChangeBroadcast$.subscribe(async () => {
            await this.load()
            this.emitChange()
        })
    }

    private emitChange (): void {
        this.epoch.bump()
        this.vault.setStore(this.store.vault)
        this.changed.next()
    }

    private migrate (config) {
        config.version ??= 0
        if (config.version < 1) {
            for (const connection of config.ssh?.connections ?? []) {
                if (connection.privateKey) {
                    connection.privateKeys = [connection.privateKey]
                    delete connection.privateKey
                }
            }
            config.version = 1
        }
        if (config.version < 2) {
            config.profiles ??= []
            if (config.terminal?.recoverTabs !== undefined) {
                config.recoverTabs = config.terminal.recoverTabs
                delete config.terminal.recoverTabs
            }
            for (const profile of config.terminal?.profiles ?? []) {
                if (profile.sessionOptions) {
                    profile.options = profile.sessionOptions
                    delete profile.sessionOptions
                }
                profile.type = 'local'
                profile.id = `local:custom:${uuidv4()}`
            }
            if (config.terminal?.profiles) {
                config.profiles = config.terminal.profiles
                delete config.terminal.profiles
                delete config.terminal.environment
                config.terminal.profile = `local:${config.terminal.profile}`
            }
            config.version = 2
        }
        if (config.version < 3) {
            delete config.ssh?.recentConnections
            for (const c of config.ssh?.connections ?? []) {
                const p = {
                    id: `ssh:${uuidv4()}`,
                    type: 'ssh',
                    icon: 'nf nf-fa-desktop',
                    name: c.name,
                    group: c.group ?? undefined,
                    color: c.color,
                    disableDynamicTitle: c.disableDynamicTitle,
                    options: c,
                }
                config.profiles.push(p)
            }
            for (const p of config.profiles ?? []) {
                if (p.type === 'ssh') {
                    if (p.options.jumpHost) {
                        p.options.jumpHost = config.profiles.find(x => x.name === p.options.jumpHost)?.id
                    }
                }
            }
            for (const c of config.serial?.connections ?? []) {
                const p = {
                    id: `serial:${uuidv4()}`,
                    type: 'serial',
                    icon: 'nf nf-fa-microchip',
                    name: c.name,
                    group: c.group ?? undefined,
                    color: c.color,
                    options: c,
                }
                config.profiles.push(p)
            }
            delete config.ssh?.connections
            delete config.serial?.connections
            delete window.localStorage.lastSerialConnection
            config.version = 3
        }
        if (config.version < 4) {
            for (const p of config.profiles ?? []) {
                if (!p.id) {
                    p.id = `${p.type}:custom:${uuidv4()}`
                }
            }
            config.version = 4
        }
        if (config.version < 5) {
            const groups: PartialProfileGroup<ProfileGroup>[] = []
            for (const p of config.profiles ?? []) {
                if (!(p.group ?? '').trim()) {
                    continue
                }

                let group = groups.find(x => x.name === p.group)
                if (!group) {
                    group = {
                        id: `${uuidv4()}`,
                        name: `${p.group}`,
                    }
                    groups.push(group)
                }
                p.group = group.id
            }

            const profileGroupCollapsed = JSON.parse(window.localStorage.profileGroupCollapsed ?? '{}')
            for (const g of groups) {
                if (profileGroupCollapsed[g.name]) {
                    const collapsed = profileGroupCollapsed[g.name]
                    delete profileGroupCollapsed[g.name]
                    profileGroupCollapsed[g.id] = collapsed
                }
            }
            window.localStorage.profileGroupCollapsed = JSON.stringify(profileGroupCollapsed)

            config.groups = groups
            config.version = 5
        }
        if (config.version < 6) {
            if (config.ssh?.clearServiceMessagesOnConnect === false) {
                config.profileDefaults ??= {}
                config.profileDefaults.ssh ??= {}
                config.profileDefaults.ssh.clearServiceMessagesOnConnect = false
                delete config.ssh?.clearServiceMessagesOnConnect
            }
            config.version = 6
        }
        if (config.version < 7) {
            if (!config.configSync?.host || config.configSync?.host === 'https://api.tabby.sh') {
                config.configSync ??= {}
                delete config.configSync.host
                delete config.configSync.token
            }
            config.version = 7
        }
        if (config.version < 8) {
            if (config.profileDefaults?.ssh?.options?.algorithms?.compression) {
                config.profileDefaults.ssh.options.algorithms.compression = ['none']
            }
            for (const p of config.profiles ?? []) {
                if (p.options?.algorithms?.compression) {
                    p.options.algorithms.compression = ['none']
                }
            }
            config.version = 8
        }
    }

    private async maybeDecryptConfig (store) {
        if (!store.encrypted) {
            return store
        }
        let decryptedVault: Vault
        while (true) {
            try {
                decryptedVault = await this.vault.decrypt(store.vault)
                break
            } catch (e) {
                if (e.toString().includes('Vault unlock cancelled')) {
                    const cancelResult = await this.platform.showMessageBox({
                        type: 'warning',
                        message: this.translate.instant('Vault is locked'),
                        detail: this.translate.instant('The vault must be unlocked to load your configuration.'),
                        buttons: [
                            this.translate.instant('Try again'),
                            this.translate.instant('Quit'),
                        ],
                        defaultId: 0,
                        cancelId: 1,
                    })
                    if (cancelResult.response === 1) {
                        this.platform.quit()
                        throw e
                    }
                    continue
                }
                let result = await this.platform.showMessageBox({
                    type: 'error',
                    message: this.translate.instant('Could not decrypt config'),
                    detail: e.toString(),
                    buttons: [
                        this.translate.instant('Try again'),
                        this.translate.instant('Erase config'),
                        this.translate.instant('Quit'),
                    ],
                    defaultId: 0,
                })
                if (result.response === 2) {
                    this.platform.quit()
                    throw e
                }
                if (result.response === 1) {
                    result = await this.platform.showMessageBox({
                        type: 'warning',
                        message: this.translate.instant('Are you sure?'),
                        detail: e.toString(),
                        buttons: [
                            this.translate.instant('Erase config'),
                            this.translate.instant('Quit'),
                        ],
                        defaultId: 1,
                        cancelId: 1,
                    })
                    if (result.response === 1) {
                        this.platform.quit()
                        throw e
                    }
                    return {}
                }
            }
        }
        delete decryptedVault.config.vault
        delete decryptedVault.config.encrypted
        delete decryptedVault.config.configSync
        return {
            ...decryptedVault.config,
            vault: store.vault,
            encrypted: store.encrypted,
            configSync: store.configSync,
        }
    }

    private async maybeEncryptConfig (store) {
        if (!store.encrypted) {
            return store
        }
        const vault = await this.vault.load()
        if (!vault) {
            throw new Error('Vault not configured')
        }
        vault.config = { ...store }
        delete vault.config.vault
        delete vault.config.encrypted
        delete vault.config.configSync
        return encryptedConfigEnvelope(await this.vault.encrypt(vault), store.configSync, store)
    }

    /**
     * An encrypted config keeps a plaintext copy of the settings the app shell reads itself
     * (see `shellSettings.ts`). If the copy on disk is missing or stale (a config encrypted by an
     * older version, by upstream Tabby, or edited by hand), rewrite the file with the same vault
     * and a fresh copy, so the shell sees the settings now (docking, tray, hotkey policy) and the
     * next start creates the window with the right frame.
     */
    private async refreshShellSettings (onDisk: any, decrypted: any): Promise<void> {
        if (!onDisk?.encrypted || !decrypted?.encrypted) {
            return
        }
        const wanted = pickShellSettings(decrypted)
        if (deepEqual(pickShellSettings(onDisk), wanted)) {
            return
        }
        try {
            await this.platform.saveConfig(serializeConfig(encryptedConfigEnvelope(onDisk.vault, onDisk.configSync, decrypted)))
        } catch (e) {
            console.warn('Could not update the plaintext shell settings of the encrypted config:', e)
        }
    }
}
