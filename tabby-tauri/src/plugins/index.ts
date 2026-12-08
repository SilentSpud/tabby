/**
 * Plugin store commands (`crates/tabby-plugins`) and URLs for the `tabby-plugin://` scheme.
 */
import { command, toError, transport } from '../io/transport'

const PLUGINS_PLUGIN = 'tabby-plugins'

/** Same shape as `PluginInfo` in `tabby-core/src/api/mainProcess.ts`. */
export interface PluginInfo {
    name: string
    packageName: string
    description: string
    version: string
    author: string
    homepage?: string
    isBuiltin: boolean
    isLegacy: boolean
    path?: string
    isOfficial?: boolean
    searchScore?: number
    info?: any // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface InstallResult {
    name: string
    version: string
    path: string
    /** Non-fatal findings, such as unbundled host-provided dependencies. */
    warnings: string[]
}

function call<T> (name: string, args?: Record<string, unknown>): Promise<T> {
    return transport().invoke<T>(command(PLUGINS_PLUGIN, name), args).catch(e => {
        throw toError(e)
    })
}

/**
 * npm search for `tabby-plugin` and legacy `terminus-plugin` packages, blacklist applied and
 * duplicates merged. Not ranked: use `sortPluginsByRelevance` from tabby-plugin-manager.
 */
export function searchPlugins (query?: string): Promise<PluginInfo[]> {
    return call('plugins_search', { query: query ?? '' })
}

export function listInstalledPlugins (): Promise<PluginInfo[]> {
    return call('plugins_list_installed')
}

/** Rejects with kind `unbundledDependencies` when the package needs unbundled dependencies. */
export function installPlugin (name: string, version: string): Promise<InstallResult> {
    return call('plugin_install', { name, version })
}

export function uninstallPlugin (name: string): Promise<void> {
    return call('plugin_uninstall', { name })
}

function isWindows (): boolean {
    return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
}

/**
 * URL of a file in an installed plugin. Windows webviews reach custom schemes as
 * `http://<scheme>.localhost/`, the others as `<scheme>://localhost/`.
 */
export function pluginUrl (packageName: string, path: string, windows = isWindows()): string {
    const encoded = path.split('/').filter(x => x).map(encodeURIComponent).join('/')
    const base = windows ? 'http://tabby-plugin.localhost' : 'tabby-plugin://localhost'
    return `${base}/${encodeURIComponent(packageName)}/${encoded}`
}
