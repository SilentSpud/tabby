/**
 * Singletons shared with third-party plugins.
 *
 * Plugins are ESM bundles that keep these packages external
 * (`import { createSignal } from 'solid-js'`, `import { ConfigService } from 'tabby-core'`).
 * At boot the host publishes its own module instances on
 * `globalThis.__tabbyShared__` and maps each specifier to a tiny generated
 * module that re-exports from there, so plugins and the app use the very same
 * solid-js runtime, rxjs classes and service tokens.
 */
export const SHARED_GLOBAL = '__tabbyShared__'

/** Specifiers listed in CONTRACTS 3.5, plus their subpaths in use */
export const SHARED_SPECIFIERS = [
    'solid-js',
    '@solidjs/web',
    'rxjs',
    'rxjs/operators',
    'tabby-core',
    'tabby-terminal',
    'tabby-settings',
    'tabby-ssh',
    'tabby-local',
] as const

export type SharedModules = Record<string, Record<string, unknown>>

function sharedRegistry (): SharedModules {
    const g = globalThis as any
    g[SHARED_GLOBAL] ??= {}
    return g[SHARED_GLOBAL]
}

/**
 * Publishes a module namespace for plugins. Built-in plugins that are not
 * imported by the entry itself (e.g. `tabby-ssh` once ported) register
 * themselves here from their `bootstrap`, or the entry registers them.
 */
export function registerSharedModule (specifier: string, namespace: Record<string, unknown>): void {
    sharedRegistry()[specifier] = namespace
}

export function getSharedModules (): SharedModules {
    return sharedRegistry()
}

/** Source of the re-export module for one shared specifier */
export function shimModuleSource (specifier: string, namespace: Record<string, unknown>): string {
    const lines = [`const m = globalThis[${JSON.stringify(SHARED_GLOBAL)}][${JSON.stringify(specifier)}];`]
    let i = 0
    for (const name of Object.keys(namespace)) {
        if (name === '__esModule') {
            continue
        }
        const local = `e${i++}`
        lines.push(`const ${local} = m[${JSON.stringify(name)}];`)
        lines.push(name === 'default' ? `export { ${local} as default };` : `export { ${local} as ${JSON.stringify(name)} };`)
    }
    return lines.join('\n')
}

export interface ImportMap {
    imports: Record<string, string>
}

/**
 * Builds the import map: every registered shared module becomes a Blob URL
 * of its shim. `createUrl` is injectable for tests.
 */
export function buildImportMap (
    modules: SharedModules = getSharedModules(),
    createUrl: (source: string) => string = source => URL.createObjectURL(new Blob([source], { type: 'text/javascript' })),
): ImportMap {
    const imports: Record<string, string> = {}
    for (const [specifier, namespace] of Object.entries(modules)) {
        imports[specifier] = createUrl(shimModuleSource(specifier, namespace))
    }
    // Old plugins imported `terminus-*` names for the same packages
    for (const [specifier, url] of Object.entries({ ...imports })) {
        if (specifier.startsWith('tabby-')) {
            imports[specifier.replace('tabby-', 'terminus-')] ??= url
        }
    }
    return { imports }
}
