/**
 * The part of the native Backend (CONTRACTS 3.1, `tabby-core/src/api/backend.ts`,
 * owned by the ts-backend workstream) the boot sequence needs: the config text
 * and the list of installed plugins. Declared structurally so the real
 * `Backend` satisfies it without this package importing it, and so the app can
 * run in a plain browser with `BrowserBootBackend`.
 */
export interface InstalledPlugin {
    /** npm package name, e.g. `tabby-docker` (the Tauri backend's PluginInfo has the short name here) */
    name: string
    /** npm package name, when `name` is the short one (`plugins_list_installed` returns PluginInfo) */
    packageName?: string
    version: string
    description?: string
    author?: string | { name?: string }
    homepage?: string
    path?: string
    /** Raw package.json, when the backend provides it */
    info?: PluginPackageJson
    [key: string]: any
}

export interface PluginPackageJson {
    name?: string
    version?: string
    keywords?: string[]
    module?: string
    main?: string
    exports?: any
    /** ESM entry inside the package, relative (preferred over `module`/`exports`/`main`) */
    tabby?: { entry?: string }
    peerDependencies?: Record<string, string>
    dependencies?: Record<string, string>
    [key: string]: any
}

export interface BootBackend {
    config: {
        /** config.yaml text; empty string if there is none */
        read (): Promise<string>
    }
    plugins: {
        listInstalled (): Promise<InstalledPlugin[]>
    }
}

const CONFIG_STORAGE_KEY = 'tabby.config.yaml'

/**
 * Development backend for `vite dev` in a browser: config lives in
 * localStorage, there are no installed plugins unless a test page sets
 * `globalThis.__TABBY_DEV_PLUGINS__`.
 */
export class BrowserBootBackend implements BootBackend {
    config = {
        read: async (): Promise<string> => {
            try {
                return globalThis.localStorage?.getItem(CONFIG_STORAGE_KEY) ?? ''
            } catch {
                return ''
            }
        },
    }

    plugins = {
        listInstalled: async (): Promise<InstalledPlugin[]> => (globalThis as any).__TABBY_DEV_PLUGINS__ ?? [],
    }
}

/**
 * Picks the backend: a platform adapter may set `globalThis.__TABBY_BACKEND__`
 * before the entry runs (the Tauri adapter does this from its own entry
 * script); otherwise the browser stub is used.
 */
export function resolveBootBackend (): BootBackend {
    return (globalThis as any).__TABBY_BACKEND__ ?? new BrowserBootBackend()
}
