import { load as loadYaml } from 'js-yaml'
import { bootstrapPlugins, type Injector, type PluginDefinition, type Provider } from 'tabby-core'
import type { BootBackend } from './backend'
import { selectThirdPartyPlugins, type PluginInfo } from './discovery'
import { loadThirdPartyPlugins, type PluginLoadFailure, type PluginLoadResult, type ProgressCallback } from './loader'

/** Same value as `BOOTSTRAP_DATA` in plugins/tabby-core/src/api/mainProcess.ts: services keep `@Inject(BOOTSTRAP_DATA)` */
export const BOOTSTRAP_DATA = 'BOOTSTRAP_DATA'

/** `BootstrapData` of plugins/tabby-core/src/api/mainProcess.ts, as far as the frontend knows it */
export interface BootstrapData {
    config: Record<string, any>
    executable: string
    isMainWindow: boolean
    windowID: number
    installedPlugins: PluginInfo[]
    userPluginsPath: string
    /** Why the app fell back to built-in plugins only (was `window.safeModeReason`) */
    safeModeReason?: unknown
}

export interface BootOptions {
    backend: BootBackend
    /** Statically imported plugins (frontend/src/builtins.ts) */
    builtins: PluginDefinition[]
    /** Versions of the shared singletons, for plugin compatibility checks */
    hostVersions: Record<string, string>
    /** Renders the app for an injector; returns its dispose function */
    mount: (injector: Injector, data: BootstrapData) => () => void
    /** Replaceable for tests */
    loadPlugins?: (plugins: PluginInfo[], onProgress?: ProgressCallback) => Promise<PluginLoadResult>
    onProgress?: ProgressCallback
    /** Extra root providers (e.g. the platform Backend) */
    providers?: Provider[]
    /**
     * Host preparation that must finish before any service is created (the
     * Angular APP_INITIALIZER of tabby-tauri); returns this window's part of
     * the bootstrap data (`app_ready` in Tauri).
     */
    prepare?: () => Promise<Partial<BootstrapData>>
}

export interface BootResult {
    injector: Injector
    data: BootstrapData
    plugins: readonly PluginDefinition[]
    safeMode: boolean
    failures: PluginLoadFailure[]
    dispose: () => void
}

export function parseConfig (text: string): Record<string, any> {
    try {
        const parsed = text.trim() ? loadYaml(text) : {}
        return parsed && typeof parsed === 'object' ? parsed as Record<string, any> : {}
    } catch (error) {
        console.error('Could not parse the config file, starting with defaults:', error)
        return {}
    }
}

/**
 * The boot sequence of app/src/entry.ts:
 * read the config, find third-party plugins (blacklists applied), load them,
 * build the root injector and render. If that fails, record the reason and
 * start again with the built-in plugins only (safe mode).
 */
export async function boot (options: BootOptions): Promise<BootResult> {
    // Independent IPC round trips: in flight together instead of one after another
    const [host, rawConfig, installed] = await Promise.all([
        options.prepare?.() ?? {},
        options.backend.config.read(),
        options.backend.plugins.listInstalled().catch(error => {
            console.error('Could not list installed plugins:', error)
            return []
        }),
    ])
    const config = parseConfig(rawConfig)
    const blacklist: string[] = Array.isArray(config.pluginBlacklist) ? config.pluginBlacklist : []
    const thirdParty = selectThirdPartyPlugins(installed, blacklist)

    const data: BootstrapData = {
        config,
        executable: '',
        isMainWindow: true,
        windowID: 1,
        installedPlugins: [...options.builtins.map(builtinInfo), ...thirdParty],
        userPluginsPath: '',
        ...host,
    }

    const load = options.loadPlugins ?? ((plugins, onProgress) => loadThirdPartyPlugins(plugins, { hostVersions: options.hostVersions, onProgress }))
    const loaded = thirdParty.length ? await load(thirdParty, options.onProgress) : { plugins: [], failures: [] }

    const start = async (plugins: PluginDefinition[]): Promise<BootResult> => {
        const { injector, plugins: flat } = await bootstrapPlugins(plugins, {
            name: 'root',
            providers: [
                { provide: BOOTSTRAP_DATA, useValue: data },
                ...options.providers ?? [],
            ],
        })
        try {
            const unmount = options.mount(injector, data)
            return {
                injector,
                data,
                plugins: flat,
                safeMode: false,
                failures: loaded.failures,
                dispose: () => {
                    unmount()
                    injector.destroy()
                },
            }
        } catch (error) {
            injector.destroy()
            throw error
        }
    }

    try {
        return await start([...options.builtins, ...loaded.plugins])
    } catch (error) {
        if (!loaded.plugins.length) {
            throw error
        }
        console.error('Bootstrap error:', error)
        console.warn('Trying safe mode')
        data.safeModeReason = error
        ;(globalThis as any).safeModeReason = error
        const result = await start(options.builtins)
        return { ...result, safeMode: true }
    }
}

function builtinInfo (plugin: PluginDefinition): PluginInfo {
    return {
        name: plugin.id.replace(/^tabby-/, ''),
        packageName: plugin.id,
        isBuiltin: true,
        isLegacy: false,
        version: plugin.version ?? '',
        description: '',
        author: 'Eugene Pankov',
    }
}
