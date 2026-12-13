/**
 * The part of the native Backend (CONTRACTS 3.1, `plugins/tabby-core/src/api/backend.ts`,
 * owned by the ts-backend workstream) the boot sequence needs: the config text
 * and the list of installed plugins. Declared structurally so the real
 * `Backend` (and the browser platform's) satisfies it without this file
 * importing it.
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
