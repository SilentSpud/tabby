/**
 * Platform for `vite dev` in a plain browser: just enough for tabby-core to
 * boot. Config lives in localStorage (same key as `BrowserBootBackend`),
 * nothing native is available. Not shipped in the Tauri app (entry.tsx picks
 * the Tauri plugin when `__TAURI_INTERNALS__` is present).
 */
import {
    Backend, BackendNotSupportedError, ConsoleLogger, DockingService, HostAppService, HostWindowService, Injectable,
    Injector, LogService, Logger, Platform, PlatformService, UpdaterService, definePlugin, corePlugin,
} from 'tabby-core'
import type {
    AppInfo, ClipboardContent, ConfigAPI, DirectoryDownload, DirectoryUpload, FileDownload, FileUpload, FsAPI, KeychainAPI,
    MessageBoxOptions, MessageBoxResult, OSInfo, PluginsAPI, ProcessAPI, Screen, StreamsAPI, SystemAPI,
} from 'tabby-core'

export const CONFIG_STORAGE_KEY = 'tabby.config.yaml'

function notSupported (what: string): () => Promise<never> {
    return async () => {
        throw new BackendNotSupportedError(what)
    }
}

function readStoredConfig (): string {
    try {
        return globalThis.localStorage?.getItem(CONFIG_STORAGE_KEY) ?? ''
    } catch {
        return ''
    }
}

function writeStoredConfig (content: string): void {
    try {
        globalThis.localStorage?.setItem(CONFIG_STORAGE_KEY, content)
    } catch (error) {
        console.warn('Could not save the config to localStorage', error)
    }
}

export class BrowserBackend extends Backend {
    streams: StreamsAPI = {
        openPty: notSupported('Local terminals'),
        restorePty: async () => null,
        openTcp: notSupported('TCP connections'),
        listenTcp: notSupported('Listening on TCP ports'),
        listSerialPorts: notSupported('Serial ports'),
        openSerial: notSupported('Serial ports'),
    } as StreamsAPI

    config: ConfigAPI = {
        path: notSupported('A config file path'),
        dir: notSupported('A config directory'),
        read: async () => readStoredConfig(),
        write: async (content: string) => writeStoredConfig(content),
    } as ConfigAPI

    keychain: KeychainAPI = {
        get: async () => null,
        set: async () => { },
        delete: async () => false,
    } as KeychainAPI

    system: SystemAPI = {
        osInfo: async (): Promise<OSInfo> => ({
            platform: 'web',
            arch: 'web',
            release: '1.0',
            version: navigator.userAgent,
            hostname: location.hostname,
            homedir: '/home',
        }),
        listFonts: async () => [],
        detectShells: async () => [],
        envVars: async () => ({}),
        appInfo: async (): Promise<AppInfo> => ({
            version: 'dev',
            portable: false,
            configDir: '',
            userPluginsDir: '',
        }),
    } as SystemAPI

    fs: FsAPI = {
        stat: notSupported('The filesystem'),
        readDir: notSupported('The filesystem'),
        readFile: notSupported('The filesystem'),
        readTextFile: notSupported('The filesystem'),
        writeFile: notSupported('The filesystem'),
        mkdir: notSupported('The filesystem'),
        remove: notSupported('The filesystem'),
        exists: async () => false,
        tempDir: notSupported('The filesystem'),
    } as FsAPI

    process: ProcessAPI = {
        spawnDetached: notSupported('Starting processes'),
        openPath: notSupported('Opening files'),
        uacSpawn: notSupported('Starting processes'),
    } as ProcessAPI

    plugins: PluginsAPI = {
        listInstalled: async () => (globalThis as any).__TABBY_DEV_PLUGINS__ ?? [],
        search: notSupported('Plugin search'),
        install: notSupported('Installing plugins'),
        uninstall: notSupported('Uninstalling plugins'),
    } as PluginsAPI
}

@Injectable()
export class BrowserPlatformService extends PlatformService {
    async readClipboard (): Promise<string> {
        return navigator.clipboard?.readText() ?? ''
    }

    setClipboard (content: ClipboardContent): void {
        navigator.clipboard?.writeText(content.text).catch(() => null)
    }

    async loadConfig (): Promise<string> {
        return readStoredConfig()
    }

    async saveConfig (content: string): Promise<void> {
        writeStoredConfig(content)
    }

    async startDownload (): Promise<FileDownload|null> { return null }
    async startDownloadDirectory (): Promise<DirectoryDownload|null> { return null }
    async startUpload (): Promise<FileUpload[]> { return [] }
    async startUploadDirectory (): Promise<DirectoryUpload> { throw new BackendNotSupportedError('Uploads') }

    getOSRelease (): string { return '1.0' }
    getAppVersion (): string { return 'dev' }

    async openExternal (url: string): Promise<void> {
        window.open(url)
    }

    async listFonts (): Promise<string[]> { return [] }

    setErrorHandler (handler: (_: any) => void): void {
        window.addEventListener('error', event => handler(event.error))
    }

    popupContextMenu (): void {
        console.warn('Context menus are not available in the browser platform')
    }

    async showMessageBox (options: MessageBoxOptions): Promise<MessageBoxResult> {
        // eslint-disable-next-line no-alert
        const ok = options.buttons.length < 2 || window.confirm(`${options.message}\n\n${options.detail ?? ''}`)
        return { response: ok ? 0 : options.cancelId ?? 1 }
    }

    async pickDirectory (): Promise<string|null> { return null }

    quit (): void {
        window.close()
    }
}

@Injectable()
export class BrowserHostWindowService extends HostWindowService {
    get isFullscreen (): boolean {
        this.windowState.track()
        return !!document.fullscreenElement
    }

    constructor () {
        super()
        document.addEventListener('fullscreenchange', () => this.windowState.bump())
        queueMicrotask(() => this.windowShown.next())
    }

    reload (): void { location.reload() }

    setTitle (title?: string): void {
        document.title = title ?? 'Tabby'
    }

    toggleFullscreen (): void {
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => null)
        } else {
            document.documentElement.requestFullscreen().catch(() => null)
        }
    }

    minimize (): void { }
    toggleMaximize (): void { }
    close (): void { window.close() }
}

@Injectable()
export class BrowserHostAppService extends HostAppService {
    get platform (): Platform { return Platform.Web }
    get configPlatform (): Platform { return Platform.Linux }

    constructor (injector: Injector) {
        super(injector)
    }

    newWindow (): void {
        window.open(location.href)
    }

    relaunch (): void {
        location.reload()
    }

    quit (): void {
        window.close()
    }
}

@Injectable()
export class BrowserLogService extends LogService {
    create (name: string): Logger {
        return new ConsoleLogger(name)
    }
}

@Injectable()
export class BrowserUpdaterService extends UpdaterService {
    async check (): Promise<boolean> { return false }
    async update (): Promise<void> { }
}

@Injectable()
export class BrowserDockingService extends DockingService {
    dock (): void { }
    getScreens (): Screen[] { return [] }
}

export const browserBackend = new BrowserBackend()

/** The platform plugin `vite dev` uses outside Tauri */
export const browserPlatformPlugin = definePlugin({
    id: 'tabby-browser-platform',
    imports: [corePlugin],
    providers: [
        { provide: Backend, useValue: browserBackend },
        { provide: PlatformService, useClass: BrowserPlatformService },
        { provide: HostWindowService, useClass: BrowserHostWindowService },
        { provide: HostAppService, useClass: BrowserHostAppService },
        { provide: LogService, useClass: BrowserLogService },
        { provide: UpdaterService, useClass: BrowserUpdaterService },
        { provide: DockingService, useClass: BrowserDockingService },
    ],
})
