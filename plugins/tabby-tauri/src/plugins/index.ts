/**
 * Plugin store search for tabby-plugin-manager, which needs the full npm metadata that
 * `Backend.plugins.search` narrows away. Install, uninstall and listing go through
 * `TauriBackend.plugins`; plugin files are served by the `tabby-plugin://` scheme
 * (`frontend/src/boot/discovery.ts`).
 */
import { getIPC, ipcErrorFields } from '../ipc'

/** Same shape as `PluginInfo` in `plugins/tabby-core/src/api/mainProcess.ts`. */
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
    info?: any
}

/** A `{ kind, message }` error from Rust */
export class PluginsError extends Error {
    constructor (public kind: string, message: string) {
        super(message)
        this.name = 'PluginsError'
    }
}

/**
 * npm search for `tabby2-plugin` packages (this fork's keyword), blacklist applied and
 * duplicates merged. Not ranked: use `sortPluginsByRelevance` from tabby-plugin-manager.
 */
export async function searchPlugins (query?: string): Promise<PluginInfo[]> {
    try {
        return await getIPC().invoke<PluginInfo[]>('plugins_search', { query: query ?? '' })
    } catch (error) {
        const fields = ipcErrorFields(error)
        throw fields ? new PluginsError(fields.kind ?? 'unknown', fields.message) : error
    }
}
