/** Injection token for {@link BootstrapData}. */
export const BOOTSTRAP_DATA = 'BOOTSTRAP_DATA'

/** A plugin known to the app, built in or installed by the user. */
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
    info?: any
    searchScore?: number
}

/** What the platform adapter knows about this window before the app boots. */
export interface BootstrapData {
    config: Record<string, any>
    executable: string
    isMainWindow: boolean
    windowID: number
    installedPlugins: PluginInfo[]
    userPluginsPath: string
}
