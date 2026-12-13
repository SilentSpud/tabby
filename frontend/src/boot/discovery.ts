import satisfies from 'semver/functions/satisfies'
import validRange from 'semver/ranges/valid'
import type { InstalledPlugin, PluginPackageJson } from './backend'
import { BUILTIN_ONLY_PLUGINS, PLUGIN_BLACKLIST } from './blacklist'

/** Same shape as `PluginInfo` in plugins/tabby-core/src/api/mainProcess.ts (BootstrapData.installedPlugins) */
export interface PluginInfo {
    name: string
    description: string
    packageName: string
    isBuiltin: boolean
    isLegacy: boolean
    version: string
    author: string
    homepage?: string
    path?: string
    info?: PluginPackageJson
}

const PLUGIN_PREFIX = 'tabby-'
const LEGACY_PLUGIN_PREFIX = 'terminus-'
/** `tabby2-plugin` is this fork's keyword; `tabby-plugin` stays accepted so installed packages keep loading */
const PLUGIN_KEYWORDS = ['tabby2-plugin', 'tabby-plugin', 'tabby-builtin-plugin', 'terminus-plugin', 'terminus-builtin-plugin']

/**
 * Turns the backend's installed-package list into loadable third-party
 * plugins, with the rules of app/src/plugins.ts `findPlugins()`:
 * name prefix, plugin keyword, blacklist, built-in-only packages, the
 * config's `pluginBlacklist` (short names), the `web` plugin, and
 * legacy `terminus-*` packages being overridden by `tabby-*` ones.
 */
export function selectThirdPartyPlugins (installed: InstalledPlugin[], configBlacklist: string[] = []): PluginInfo[] {
    let found: PluginInfo[] = []
    for (const pkg of installed) {
        // `plugins_list_installed` returns PluginInfo (short `name`, npm `packageName`)
        const packageName: string = pkg.packageName ?? pkg.info?.name ?? pkg.name
        if (!packageName.startsWith(PLUGIN_PREFIX) && !packageName.startsWith(LEGACY_PLUGIN_PREFIX)) {
            continue
        }
        if (PLUGIN_BLACKLIST.includes(packageName) || BUILTIN_ONLY_PLUGINS.includes(packageName)) {
            continue
        }
        const keywords = pkg.info?.keywords
        if (pkg.info && !keywords?.some(k => PLUGIN_KEYWORDS.includes(k))) {
            continue
        }
        const name = packageName.startsWith(PLUGIN_PREFIX) ? packageName.substring(PLUGIN_PREFIX.length) : packageName.substring(LEGACY_PLUGIN_PREFIX.length)
        if (name === 'web' || configBlacklist.includes(name)) {
            continue
        }
        const author = typeof pkg.author === 'object' ? pkg.author?.name ?? '' : pkg.author ?? ''
        const info: PluginInfo = {
            name,
            packageName,
            isBuiltin: false,
            isLegacy: !!keywords?.some(k => k.startsWith('terminus-')) || packageName.startsWith(LEGACY_PLUGIN_PREFIX),
            version: pkg.version,
            description: pkg.description ?? '',
            author,
            homepage: pkg.homepage,
            path: pkg.path,
            info: pkg.info,
        }
        const existing = found.find(x => x.name === name)
        if (existing) {
            if (existing.isLegacy && !info.isLegacy) {
                found = found.filter(x => x !== existing)
            } else {
                continue
            }
        }
        found.push(info)
    }
    return found.sort((a, b) => a.name > b.name ? 1 : -1)
}

/** The package's ESM entry, relative to the package root */
export function pluginEntry (info: PluginPackageJson | undefined): string {
    const exp = info?.exports
    const fromExports = typeof exp === 'string'
        ? exp
        : exp?.['.']?.import ?? (typeof exp?.['.'] === 'string' ? exp['.'] : undefined) ?? exp?.import
    const entry = info?.tabby?.entry ?? (typeof fromExports === 'string' ? fromExports : undefined) ?? info?.module ?? info?.main ?? 'index.js'
    return entry.replace(/^\.\//, '')
}

/**
 * URL of a file served by the `tabby-plugin` scheme (CONTRACTS 2.2:
 * `tabby-plugin://<package>/<path>`). WebView2 (Windows) and Android
 * expose Tauri custom schemes as `http://<scheme>.localhost/` instead.
 */
export function pluginFileUrl (packageName: string, file: string, userAgent = globalThis.navigator?.userAgent ?? ''): string {
    const path = `${encodeURIComponent(packageName).replace(/%40/g, '@').replace(/%2F/gi, '/')}/${file.split('/').map(encodeURIComponent).join('/')}`
    if (/Windows|Android/.test(userAgent)) {
        return `http://tabby-plugin.localhost/${path}`
    }
    return `tabby-plugin://${path}`
}

/**
 * Plugins share the host's solid-js through the import map, so a plugin
 * built against another major line of Solid would break at runtime. A plugin
 * is incompatible if its `peerDependencies` (or `dependencies`) range for a
 * shared singleton does not accept the host's version.
 * Returns the reason, or `null` if compatible.
 */
export function checkSharedVersions (info: PluginPackageJson | undefined, hostVersions: Record<string, string>): string | null {
    for (const [pkg, hostVersion] of Object.entries(hostVersions)) {
        const range = info?.peerDependencies?.[pkg] ?? info?.dependencies?.[pkg]
        if (!range || range === '*' || range.startsWith('workspace:')) {
            continue
        }
        if (!validRange(range)) {
            return `unparseable ${pkg} range "${range}"`
        }
        if (!satisfies(hostVersion, range, { includePrerelease: true })) {
            return `requires ${pkg}@${range}, the app provides ${hostVersion}`
        }
    }
    return null
}
