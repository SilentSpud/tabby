import semverValid from 'semver/functions/valid.js'
import { Observable, from, map, of, catchError } from 'rxjs'
import { Injectable, Inject, Backend, Logger, LogService, BOOTSTRAP_DATA, Version, type BootstrapData, type PluginInfo } from 'tabby-core'
import { sortPluginsByRelevance } from './pluginSearchRanking'

/** Packages that are never offered for installation (the loader refuses them too) */
export const PLUGIN_BLACKLIST = [
    'terminus-shell-selector',
    'terminus-scrollbar',
    'terminus-clickable-links',
    'tabby-clickable-links',
    'terminus-clickable-ips',
    'terminus-elastic-quick-commands',
    'terminus-elastic-quick-cmds',
    'tabby-fig',
    'tabby-plugin-fig-integration',
    'tabby-better-sidebar',
    'tabby-better-sidebar-miller',
]

/**
 * Plugin search, install and uninstall on the `Backend` plugins API
 * (`plugins_search`, `plugin_install`, `plugin_uninstall`; registry access,
 * blacklist and de-duplication run in Rust).
 */
@Injectable({ providedIn: 'root' })
export class PluginManagerService {
    logger: Logger
    userPluginsPath: string

    /** Installed plugins, sorted by name; reactive */
    get installedPlugins (): PluginInfo[] { this.installedVersion.track(); return this._installedPlugins }
    private _installedPlugins: PluginInfo[]
    private installedVersion = new Version('installed-plugins')

    private constructor (
        log: LogService,
        private backend: Backend,
        @Inject(BOOTSTRAP_DATA) bootstrapData: BootstrapData,
    ) {
        this.logger = log.create('pluginManager')
        this._installedPlugins = [...bootstrapData.installedPlugins]
        this._installedPlugins.sort((a, b) => a.name.localeCompare(b.name))
        this.userPluginsPath = bootstrapData.userPluginsPath
    }

    listAvailable (query?: string): Observable<PluginInfo[]> {
        return from(this.backend.plugins.search(query ?? '')).pipe(
            map(plugins => sortPluginsByRelevance(plugins as unknown as PluginInfo[], query)),
            catchError(err => {
                this.logger.error('Failed to search available plugins', err)
                return of<PluginInfo[]>([])
            }),
        )
    }

    listInstalled (query: string): Observable<PluginInfo[]> {
        return of(this._installedPlugins.filter(x => x.name.includes(query)))
    }

    async installPlugin (plugin: PluginInfo): Promise<void> {
        if (!/^(tabby|terminus)-[a-zA-Z0-9._-]+$/.test(plugin.packageName) || PLUGIN_BLACKLIST.includes(plugin.packageName)) {
            throw new Error(`Refusing to install disallowed package: ${plugin.packageName}`)
        }
        if (!semverValid(plugin.version)) {
            throw new Error(`Refusing to install package with invalid version: ${plugin.version}`)
        }
        try {
            await this.backend.plugins.install(plugin.packageName, plugin.version)
            this.setInstalled([...this._installedPlugins.filter(x => x.packageName !== plugin.packageName), plugin])
        } catch (err) {
            this.logger.error(err)
            throw err
        }
    }

    async uninstallPlugin (plugin: PluginInfo): Promise<void> {
        try {
            await this.backend.plugins.uninstall(plugin.packageName)
            this.setInstalled(this._installedPlugins.filter(x => x.packageName !== plugin.packageName))
        } catch (err) {
            this.logger.error(err)
            throw err
        }
    }

    private setInstalled (plugins: PluginInfo[]) {
        this._installedPlugins = plugins.sort((a, b) => a.name.localeCompare(b.name))
        this.installedVersion.bump()
    }
}
