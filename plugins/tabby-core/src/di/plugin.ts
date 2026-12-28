import { Injector, runInInjectionContext } from './injector'
import { Provider, flattenProviders, providedClass } from './provider'
import { AbstractType, InjectionToken } from './token'

const PLUGIN_MARKER = Symbol.for('tabby.plugin')

/**
 * A plugin: what an NgModule with providers used to be.
 *
 * ```ts
 * export default definePlugin({
 *     id: 'tabby-ssh',
 *     imports: [coreUiPlugin],
 *     providers: [
 *         { provide: ProfileProvider, useClass: SSHProfilesService, multi: true },
 *         { provide: CommandProvider, useExisting: SSHCommandProvider, multi: true },
 *     ],
 *     bootstrap: injector => { injector.get(SSHService).init() },
 * })
 * ```
 */
export interface PluginDefinition {
    /** Unique id, normally the npm package name (`tabby-ssh`) */
    id: string
    /** Version of the plugin package, informational */
    version?: string
    providers?: Provider[]
    /** Plugins this one needs; they are registered first and only once */
    imports?: PluginDefinition[]
    /**
     * Runs once after the root injector is created, in plugin order (imports
     * first), inside an injection context. Replaces the NgModule constructor.
     */
    bootstrap?: (injector: Injector) => void | Promise<void>
    /** Free-form extension data (e.g. lazily loaded settings tabs) */
    [key: string]: unknown
}

/** Declares a plugin. Returns the same object, frozen and marked. */
export function definePlugin<T extends PluginDefinition> (definition: T): Readonly<T> {
    if (!definition.id) {
        throw new Error('definePlugin(): `id` is required')
    }
    Object.defineProperty(definition, PLUGIN_MARKER, { value: true })
    return Object.freeze(definition)
}

/** Whether a value came from `definePlugin()`, to check what a module exports */
export function isPluginDefinition (value: unknown): value is PluginDefinition {
    return !!value && typeof value === 'object' && (value as any)[PLUGIN_MARKER] === true
}

/** Imports first, depth first, each id once */
export function flattenPlugins (plugins: PluginDefinition[]): PluginDefinition[] {
    const result: PluginDefinition[] = []
    const seen = new Map<string, PluginDefinition>()
    const visiting = new Set<string>()
    const visit = (plugin: PluginDefinition) => {
        const known = seen.get(plugin.id)
        if (known) {
            if (known !== plugin) {
                console.warn(`Plugin ${plugin.id} is registered twice with different definitions; keeping the first one`)
            }
            return
        }
        if (visiting.has(plugin.id)) {
            throw new Error(`Plugin import cycle through ${plugin.id}`)
        }
        visiting.add(plugin.id)
        for (const imported of plugin.imports ?? []) {
            visit(imported)
        }
        visiting.delete(plugin.id)
        seen.set(plugin.id, plugin)
        result.push(plugin)
    }
    plugins.forEach(visit)
    return result
}

/**
 * Which plugin contributed which service class. Replaces the
 * `window.pluginModules` scan in `ConfigService.enabledServices()`.
 * Provided by `bootstrapPlugins()`.
 */
export class PluginRegistry {
    private classToPlugin = new Map<AbstractType, string>()

    constructor (readonly plugins: readonly PluginDefinition[]) {
        for (const plugin of plugins) {
            for (const p of flattenProviders(plugin.providers)) {
                const cls = providedClass(p)
                if (cls && !this.classToPlugin.has(cls)) {
                    this.classToPlugin.set(cls, plugin.id)
                }
            }
        }
    }

    /** Ids of the loaded plugins, in bootstrap order */
    get ids (): string[] {
        return this.plugins.map(x => x.id)
    }

    /** The loaded plugin with this id */
    find (id: string): PluginDefinition | undefined {
        return this.plugins.find(x => x.id === id)
    }

    /** Id of the plugin that provides this class or an instance of it */
    pluginOf (classOrInstance: unknown): string | undefined {
        if (!classOrInstance) {
            return undefined
        }
        const cls = typeof classOrInstance === 'function' ? classOrInstance : (classOrInstance as object).constructor
        return this.classToPlugin.get(cls as AbstractType)
    }
}

/** All loaded plugin definitions, in bootstrap order */
export const PLUGINS = new InjectionToken<readonly PluginDefinition[]>('PLUGINS')

/** Options of `bootstrapPlugins()` */
export interface BootstrapPluginsOptions {
    /** Extra providers for the root injector (e.g. `BOOTSTRAP_DATA`, a `Backend`) */
    providers?: Provider[]
    /** Parent of the created injector; normally none */
    parent?: Injector
    name?: string
}

/** The root injector and the plugins it was built from, in bootstrap order */
export interface BootstrappedApp {
    injector: Injector
    plugins: readonly PluginDefinition[]
}

/**
 * Creates the root injector from plugins and runs their `bootstrap` hooks.
 * Extra providers come last, so they override plugin providers.
 */
export async function bootstrapPlugins (plugins: PluginDefinition[], options: BootstrapPluginsOptions = {}): Promise<BootstrappedApp> {
    const ordered = Object.freeze(flattenPlugins(plugins))
    const registry = new PluginRegistry(ordered)
    const injector = Injector.create({
        name: options.name ?? 'root',
        parent: options.parent ?? null,
        providers: [
            ...ordered.map(p => p.providers ?? []),
            { provide: PLUGINS, useValue: ordered },
            { provide: PluginRegistry, useValue: registry },
            ...options.providers ?? [],
        ],
    })
    for (const plugin of ordered) {
        if (plugin.bootstrap) {
            try {
                await runInInjectionContext(injector, () => plugin.bootstrap!(injector))
            } catch (error) {
                injector.destroy()
                throw new PluginBootstrapError(plugin.id, error)
            }
        }
    }
    return { injector, plugins: ordered }
}

/** Thrown when a plugin's `bootstrap` hook fails; the injector has already been destroyed */
export class PluginBootstrapError extends Error {
    constructor (readonly pluginId: string, readonly cause: unknown) {
        super(`Plugin ${pluginId} failed to bootstrap: ${cause instanceof Error ? cause.message : String(cause)}`)
        this.name = 'PluginBootstrapError'
    }
}
