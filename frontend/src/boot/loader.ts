import { isPluginDefinition, type PluginDefinition } from 'tabby-core'
import { buildImportMap, type ImportMap } from './importMap'
import { checkSharedVersions, pluginEntry, pluginFileUrl, type PluginInfo } from './discovery'

export interface ModuleImporter {
    addImportMap (map: ImportMap): void
    import (url: string): Promise<any>
}

export interface PluginLoadFailure {
    plugin: PluginInfo
    error: unknown
}

export interface PluginLoadResult {
    plugins: PluginDefinition[]
    failures: PluginLoadFailure[]
}

export type ProgressCallback = (current: number, total: number) => void

/**
 * es-module-shims in shim mode: `importShim()` applies import maps added
 * at any time (native import maps are frozen once the first module loaded,
 * which Vite's own bundle already did, and WebKit has no dynamic import
 * maps). Loaded lazily, only when there are third-party plugins.
 */
export async function esModuleShimsImporter (): Promise<ModuleImporter> {
    const g = globalThis as any
    g.esmsInitOptions = { ...g.esmsInitOptions, shimMode: true, mapOverrides: true }
    await import('es-module-shims')
    const importShim = g.importShim
    return {
        addImportMap: map => importShim.addImportMap(map),
        import: url => importShim(url),
    }
}

/**
 * Loads third-party ESM plugins from `tabby-plugin://`. A plugin whose
 * default export is not a `definePlugin()` result, that throws while
 * loading, or that targets another solid-js line is skipped and reported in
 * `failures` (the old loader logged and continued the same way).
 */
export async function loadThirdPartyPlugins (
    plugins: PluginInfo[],
    options: {
        hostVersions: Record<string, string>
        importer?: ModuleImporter | (() => Promise<ModuleImporter>)
        importMap?: ImportMap
        onProgress?: ProgressCallback
    },
): Promise<PluginLoadResult> {
    const result: PluginLoadResult = { plugins: [], failures: [] }
    const candidates = plugins.filter(plugin => {
        const incompatible = checkSharedVersions(plugin.info, options.hostVersions)
        if (incompatible) {
            result.failures.push({ plugin, error: new Error(`${plugin.packageName}: ${incompatible}`) })
        }
        return !incompatible
    })
    if (!candidates.length) {
        return result
    }

    const importer = typeof options.importer === 'function'
        ? await options.importer()
        : options.importer ?? await esModuleShimsImporter()
    importer.addImportMap(options.importMap ?? buildImportMap())

    let done = 0
    const loaded: (PluginDefinition | null)[] = candidates.map(() => null)
    options.onProgress?.(0, candidates.length)
    await Promise.all(candidates.map(async (plugin, index) => {
        const url = pluginFileUrl(plugin.packageName, pluginEntry(plugin.info))
        try {
            const module = await importer.import(url)
            const definition = module?.default
            if (!isPluginDefinition(definition)) {
                throw new Error(`${plugin.packageName} does not export a definePlugin() result as default (is it an Angular-era plugin?)`)
            }
            loaded[index] = definition
        } catch (error) {
            console.error(`Could not load ${plugin.name}:`, error)
            result.failures.push({ plugin, error })
        }
        options.onProgress?.(++done, candidates.length)
    }))
    // Stable (alphabetical) order regardless of load timing
    result.plugins = loaded.filter((x): x is PluginDefinition => !!x)
    return result
}
