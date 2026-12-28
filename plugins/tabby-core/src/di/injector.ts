import {
    Dependency, InjectFlags, InjectOptions, dependencyFromDepsEntry, getConstructorDependencies,
    getInjectableOptions, normalizeInjectOptions,
} from './decorators'
import { NormalizedProvider, Provider, flattenProviders, normalizeProvider } from './provider'
import { InjectionToken, ProviderToken, Type, stringifyToken } from './token'

/** Sentinel: `get()` throws when nothing provides the token */
export const THROW_IF_NOT_FOUND = Symbol('THROW_IF_NOT_FOUND')

/** Thrown when nothing provides a required token; `path` is the chain of dependencies that led to it */
export class NoProviderError extends Error {
    constructor (readonly token: ProviderToken, readonly path: ProviderToken[]) {
        super(`No provider for ${stringifyToken(token)}${path.length ? ` (${[...path, token].map(stringifyToken).join(' -> ')})` : ''}`)
        this.name = 'NoProviderError'
    }
}

/** Thrown when creating a token needs that same token again */
export class CyclicDependencyError extends Error {
    constructor (readonly path: ProviderToken[]) {
        super(`Cyclic dependency: ${path.map(stringifyToken).join(' -> ')}`)
        this.name = 'CyclicDependencyError'
    }
}

const CREATING = Symbol('CREATING')
const NOT_CREATED = Symbol('NOT_CREATED')

interface SingleRecord {
    multi: false
    provider: NormalizedProvider
    value: unknown
}

interface MultiRecord {
    multi: true
    providers: NormalizedProvider[]
    value: unknown
}

type Record = SingleRecord | MultiRecord

/** Options of `Injector.create()` */
export interface InjectorCreateOptions {
    providers?: Provider[]
    parent?: Injector | null
    /** Shown in error messages and dev tools */
    name?: string
}

// Injection context ---------------------------------------------------------

let currentInjector: Injector | null = null
const resolutionPath: ProviderToken[] = []

type FallbackReader = () => Injector | null
let fallbackReader: FallbackReader | null = null
type InstantiationWrapper = <T>(create: () => T) => T
let instantiationWrapper: InstantiationWrapper = create => create()

/**
 * Hooks used by the Solid integration (`./solid.tsx`): `inject()` outside of
 * a constructor reads the injector from the component context, and services
 * are constructed outside of any reactive owner so their signals and effects
 * live as long as the injector rather than the component that asked first.
 * @internal
 */
export function setInjectionHooks (hooks: { fallback?: FallbackReader, wrapInstantiation?: InstantiationWrapper }): void {
    if (hooks.fallback) {
        fallbackReader = hooks.fallback
    }
    if (hooks.wrapInstantiation) {
        instantiationWrapper = hooks.wrapInstantiation
    }
}

/** Runs `fn` with `injector` as the injection context, so `inject()` works inside it */
export function runInInjectionContext<T> (injector: Injector, fn: () => T): T {
    const previous = currentInjector
    currentInjector = injector
    try {
        return fn()
    } finally {
        currentInjector = previous
    }
}

/** The injector of the current injection context, if any */
export function getCurrentInjector (): Injector | null {
    return currentInjector ?? fallbackReader?.() ?? null
}

/**
 * Returns the instance for `token` from the current injection context:
 * - inside a constructor, field initializer or factory run by an injector
 * - inside a Solid component rendered under `<InjectorProvider>`
 * - inside `runInInjectionContext()`
 */
export function inject<T> (token: ProviderToken<T>): T
export function inject<T> (token: ProviderToken<T>, options: InjectOptions & { optional: true }): T | null
export function inject<T> (token: ProviderToken<T>, options?: InjectOptions | InjectFlags): T
export function inject<T> (token: ProviderToken<T>, options?: InjectOptions | InjectFlags): T | null {
    const injector = getCurrentInjector()
    if (!injector) {
        throw new Error(
            `inject(${stringifyToken(token)}) must be called from an injection context: a constructor or factory ` +
            'run by an injector, a component under <InjectorProvider>, or runInInjectionContext()',
        )
    }
    const flags = normalizeInjectOptions(options)
    return injector.get(token, flags.optional ? null : THROW_IF_NOT_FOUND as any, flags)
}

// Injector ------------------------------------------------------------------

/**
 * Hierarchical dependency injector with Angular's semantics:
 * - providers are lazy singletons per injector
 * - lookups walk up to the parent; instances are created in the injector that
 *   holds the provider, with their dependencies resolved from there
 * - classes and tokens declared `providedIn: 'root'` are created in the root
 *   injector on first use without being listed anywhere
 * - `multi: true` providers collect into an array; a child injector's multi
 *   providers replace (not extend) the parent's, as in Angular
 */
export class Injector {
    static readonly THROW_IF_NOT_FOUND = THROW_IF_NOT_FOUND

    readonly parent: Injector | null
    readonly name: string
    private records = new Map<ProviderToken, Record>()
    private instances: unknown[] = []
    private children = new Set<Injector>()
    private destroyCallbacks: (() => void)[] = []
    private destroyed = false

    /** Creates an injector from providers or options; without `parent` it is a root */
    static create (options: InjectorCreateOptions | Provider[]): Injector {
        if (Array.isArray(options)) {
            options = { providers: options }
        }
        return new Injector(options.providers ?? [], options.parent ?? null, options.name)
    }

    constructor (providers: Provider[] = [], parent: Injector | null = null, name?: string) {
        this.parent = parent
        this.name = name ?? (parent ? 'child' : 'root')
        parent?.children.add(this)
        for (const p of flattenProviders(providers)) {
            this.addProvider(normalizeProvider(p))
        }
    }

    /** The topmost injector, where `providedIn: 'root'` services live */
    get root (): Injector {
        let injector: Injector = this
        while (injector.parent) {
            injector = injector.parent
        }
        return injector
    }

    /** True once `destroy()` has run; `get()`, `provide()` and `instantiate()` then throw */
    get isDestroyed (): boolean {
        return this.destroyed
    }

    /** Creates a child injector (per tab, per component, ...) */
    createChild (providers: Provider[] = [], name?: string): Injector {
        return new Injector(providers, this, name)
    }

    /**
     * Returns the instance for `token`.
     * Multi tokens return an array. When nothing provides the token, returns
     * `notFoundValue` if given, `null` with `{ optional: true }`, else throws.
     */
    get<T> (token: ProviderToken<T>): T
    get<T> (token: ProviderToken<T>, notFoundValue: T, flags?: InjectFlags | InjectOptions): T
    get<T> (token: ProviderToken<T>, notFoundValue?: T | null, flags?: InjectFlags | InjectOptions): T | null
    get<T> (token: ProviderToken<T>, notFoundValue: any = THROW_IF_NOT_FOUND, flags?: InjectFlags | InjectOptions): T | null {
        this.assertAlive()
        const options = normalizeInjectOptions(flags)
        if (notFoundValue === THROW_IF_NOT_FOUND && options.optional) {
            notFoundValue = null
        }

        const start: Injector | null = options.skipSelf ? this.parent : this
        if (token === Injector as any) {
            return (start ?? notFoundValue) as T
        }

        for (let injector = start; injector; injector = options.self ? null : injector.parent) {
            const record = injector.records.get(token)
            if (record) {
                return injector.resolveRecord(token, record) as T
            }
        }

        // providedIn: 'root' services and tokens
        if (!options.self || this.parent === null) {
            const root = this.root
            const rootProvider = autoProvider(token)
            if (rootProvider) {
                if (options.self && root !== this) {
                    return notFound(token, notFoundValue)
                }
                const record: SingleRecord = { multi: false, provider: rootProvider, value: NOT_CREATED }
                root.records.set(token, record)
                return root.resolveRecord(token, record) as T
            }
        }

        return notFound(token, notFoundValue)
    }

    /**
     * All instances for a token: the array of a multi provider, a single
     * provider as a one-element array, or `[]` when nothing provides it.
     */
    getAll<T> (token: ProviderToken<T>): T[] {
        const value = this.get<T | T[] | null>(token, null)
        if (value === null || value === undefined) {
            return []
        }
        if (this.isMulti(token)) {
            return value as T[]
        }
        return [value as T]
    }

    /** Whether this injector or an ancestor provides the token (`providedIn: 'root'` counts) */
    has (token: ProviderToken, options?: { self?: boolean }): boolean {
        for (let injector: Injector | null = this; injector; injector = options?.self ? null : injector.parent) {
            if (injector.records.has(token)) {
                return true
            }
        }
        return token === Injector as any || !options?.self && !!autoProvider(token)
    }

    /** Whether the token is provided with `multi: true` (nearest provider wins) */
    isMulti (token: ProviderToken): boolean {
        for (let injector: Injector | null = this; injector; injector = injector.parent) {
            const record = injector.records.get(token)
            if (record) {
                return record.multi
            }
        }
        return false
    }

    /** Adds providers after creation. Fails for tokens that were already instantiated. */
    provide (...providers: Provider[]): void {
        this.assertAlive()
        for (const p of flattenProviders(providers)) {
            const normalized = normalizeProvider(p)
            const existing = this.records.get(normalized.provide)
            if (existing && existing.value !== NOT_CREATED && existing.value !== CREATING) {
                throw new Error(`${stringifyToken(normalized.provide)} has already been instantiated`)
            }
            this.addProvider(normalized)
        }
    }

    /** Constructs a class with dependencies from this injector without registering it */
    instantiate<T> (cls: Type<T>, deps?: any[]): T {
        this.assertAlive()
        return this.construct(cls, deps?.map(dependencyFromDepsEntry) ?? getConstructorDependencies(cls), false)
    }

    /** Registers a callback that runs when the injector is destroyed */
    onDestroy (callback: () => void): () => void {
        this.destroyCallbacks.push(callback)
        return () => {
            this.destroyCallbacks = this.destroyCallbacks.filter(x => x !== callback)
        }
    }

    /**
     * Destroys child injectors, then calls `ngOnDestroy()` / `onDestroy()` on
     * every instance this injector created, in reverse creation order.
     */
    destroy (): void {
        if (this.destroyed) {
            return
        }
        for (const child of [...this.children]) {
            child.destroy()
        }
        this.destroyed = true
        this.parent?.children.delete(this)
        const errors: unknown[] = []
        for (const instance of this.instances.reverse()) {
            try {
                const obj = instance as any
                if (typeof obj?.ngOnDestroy === 'function') {
                    obj.ngOnDestroy()
                } else if (typeof obj?.onDestroy === 'function') {
                    obj.onDestroy()
                }
            } catch (e) {
                errors.push(e)
            }
        }
        for (const callback of this.destroyCallbacks) {
            try {
                callback()
            } catch (e) {
                errors.push(e)
            }
        }
        this.instances = []
        this.records.clear()
        if (errors.length) {
            throw errors[0]
        }
    }

    /** Names the injector in error messages */
    toString (): string {
        return `Injector(${this.name})`
    }

    // -----------------------------------------------------------------------

    private assertAlive () {
        if (this.destroyed) {
            throw new Error(`${this} has been destroyed`)
        }
    }

    private addProvider (provider: NormalizedProvider) {
        const existing = this.records.get(provider.provide)
        if (provider.multi) {
            if (existing && !existing.multi) {
                throw new Error(`Cannot mix multi and non-multi providers for ${stringifyToken(provider.provide)}`)
            }
            if (existing) {
                existing.providers.push(provider)
            } else {
                this.records.set(provider.provide, { multi: true, providers: [provider], value: NOT_CREATED })
            }
        } else {
            if (existing?.multi) {
                throw new Error(`Cannot mix multi and non-multi providers for ${stringifyToken(provider.provide)}`)
            }
            // last one wins, as in Angular
            this.records.set(provider.provide, { multi: false, provider, value: NOT_CREATED })
        }
    }

    private resolveRecord (token: ProviderToken, record: Record): unknown {
        if (record.value === CREATING) {
            throw new CyclicDependencyError([...resolutionPath, token])
        }
        if (record.value !== NOT_CREATED) {
            return record.value
        }
        record.value = CREATING
        resolutionPath.push(token)
        try {
            const value = record.multi
                ? record.providers.map(p => this.createFromProvider(p))
                : this.createFromProvider(record.provider)
            record.value = value
            return value
        } catch (e) {
            record.value = NOT_CREATED
            throw e
        } finally {
            resolutionPath.pop()
        }
    }

    private createFromProvider (provider: NormalizedProvider): unknown {
        switch (provider.kind) {
            case 'value':
                return provider.useValue
            case 'existing':
                return this.get(provider.useExisting)
            case 'factory': {
                const deps = (provider.deps ?? []).map(dependencyFromDepsEntry)
                return instantiationWrapper(() => runInInjectionContext(this, () => {
                    const value = provider.useFactory(...deps.map(d => this.resolveDependency(d)))
                    this.track(value)
                    return value
                }))
            }
            case 'class': {
                const deps = provider.deps ? provider.deps.map(dependencyFromDepsEntry) : getConstructorDependencies(provider.useClass)
                return this.construct(provider.useClass, deps, true)
            }
        }
    }

    private construct<T> (cls: Type<T>, deps: Dependency[], track: boolean): T {
        return instantiationWrapper(() => runInInjectionContext(this, () => {
            const args = deps.map(d => this.resolveDependency(d))
            const instance = new cls(...args)
            if (track) {
                this.track(instance)
            }
            return instance
        }))
    }

    private resolveDependency (dep: Dependency): unknown {
        return this.get(dep.token, dep.optional ? null : THROW_IF_NOT_FOUND, {
            optional: dep.optional,
            self: dep.self,
            skipSelf: dep.skipSelf,
        })
    }

    private track (value: unknown) {
        if (value && typeof value === 'object' && !this.instances.includes(value)) {
            this.instances.push(value)
        }
    }
}

function notFound (token: ProviderToken, notFoundValue: unknown): any {
    if (notFoundValue === THROW_IF_NOT_FOUND) {
        throw new NoProviderError(token, [...resolutionPath])
    }
    return notFoundValue
}

/** Provider for a token declared `providedIn: 'root'`, if any */
function autoProvider (token: ProviderToken): NormalizedProvider | null {
    if (token instanceof InjectionToken) {
        const { providedIn, factory } = token.options ?? {}
        if ((providedIn === 'root' || providedIn === 'any') && factory) {
            return { kind: 'factory', provide: token, multi: false, useFactory: factory, source: token }
        }
        return null
    }
    const options = getInjectableOptions(token)
    if (!options || !options.providedIn || typeof token !== 'function') {
        return null
    }
    if ('useValue' in options) {
        return { kind: 'value', provide: token, multi: false, useValue: options.useValue, source: token }
    }
    if (options.useFactory) {
        return { kind: 'factory', provide: token, multi: false, useFactory: options.useFactory, deps: options.deps, source: token }
    }
    if (options.useExisting) {
        return { kind: 'existing', provide: token, multi: false, useExisting: options.useExisting, source: token }
    }
    return { kind: 'class', provide: token, multi: false, useClass: (options.useClass ?? token) as Type, source: token }
}
