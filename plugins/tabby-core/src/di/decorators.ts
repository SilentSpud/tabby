/* eslint-disable @typescript-eslint/no-unsafe-function-type */
import { getOwnParamTypes } from './reflect'
import { ProviderToken, Type, resolveForwardRef, stringifyToken } from './token'

/**
 * Same numeric values as Angular's `InjectFlags`
 * @deprecated use {@link InjectOptions}
 */
export enum InjectFlags {
    Default = 0,
    Host = 1,
    Self = 2,
    SkipSelf = 4,
    Optional = 8,
}

/** How `inject()` and `Injector.get()` look a token up */
export interface InjectOptions {
    optional?: boolean
    self?: boolean
    skipSelf?: boolean
    /** Accepted for compatibility; behaves like `self` once the component tree is not an injector tree */
    host?: boolean
}

/** A resolved constructor or factory dependency */
export interface Dependency {
    token: ProviderToken
    optional: boolean
    self: boolean
    skipSelf: boolean
}

export function normalizeInjectOptions (flags?: InjectFlags | InjectOptions): InjectOptions {
    if (flags === undefined) {
        return {}
    }
    if (typeof flags === 'number') {
        return {
            optional: !!(flags & InjectFlags.Optional),
            self: !!(flags & InjectFlags.Self) || !!(flags & InjectFlags.Host),
            skipSelf: !!(flags & InjectFlags.SkipSelf),
        }
    }
    return { ...flags, self: flags.self || flags.host }
}

// ---------------------------------------------------------------------------
// Parameter decorators: callable as `@Optional()` and constructible as
// `new Optional()` (for `deps: [[new Optional(), Token]]`), like Angular's.

const paramAnnotations = new WeakMap<object, any[][]>()

interface ParamDecorator<A extends any[], I> {
    (...args: A): (target: object, propertyKey: string | symbol | undefined, parameterIndex: number) => void
    new (...args: A): I
}

function makeParamDecorator<A extends any[], I> (name: string, init: (self: any, ...args: A) => void): ParamDecorator<A, I> {
    function Decorator (this: any, ...args: A): any {
        if (this instanceof Decorator) {
            init(this, ...args)
            return this
        }
        const annotation = new (Decorator as any)(...args)
        return (target: object, propertyKey: string | symbol | undefined, parameterIndex: number) => {
            if (propertyKey !== undefined || typeof parameterIndex !== 'number') {
                // method parameter decorators carry no DI meaning
                return
            }
            let list = paramAnnotations.get(target)
            if (!list) {
                list = []
                paramAnnotations.set(target, list)
            }
            list[parameterIndex] ??= []
            list[parameterIndex].push(annotation)
        }
    }
    Object.defineProperty(Decorator, 'name', { value: name })
    return Decorator as unknown as ParamDecorator<A, I>
}

/** What `new Inject(token)` yields, for use in a `deps` entry */
export interface Inject { token: ProviderToken }
/** `@Inject(token)`: inject by token instead of by the parameter's type */
export const Inject = makeParamDecorator<[token: ProviderToken], Inject>('Inject', (self, token) => {
    self.token = token
})

/** What `new Optional()` yields, for use in a `deps` entry */
export interface Optional { readonly optional: true }
/** `@Optional()`: inject `null` when nothing provides the token */
export const Optional = makeParamDecorator<[], Optional>('Optional', self => {
    self.optional = true
})

/** What `new Self()` yields, for use in a `deps` entry */
export interface Self { readonly self: true }
/** `@Self()`: look only in the injector that creates the instance */
export const Self = makeParamDecorator<[], Self>('Self', self => {
    self.self = true
})

/** What `new SkipSelf()` yields, for use in a `deps` entry */
export interface SkipSelf { readonly skipSelf: true }
/** `@SkipSelf()`: start the lookup in the parent injector */
export const SkipSelf = makeParamDecorator<[], SkipSelf>('SkipSelf', self => {
    self.skipSelf = true
})

/** What `new Host()` yields, for use in a `deps` entry */
export interface Host { readonly host: true }
/**
 * `@Host()`: behaves like `@Self()`
 * @deprecated use {@link Self}
 */
export const Host = makeParamDecorator<[], Host>('Host', self => {
    self.host = true
})

// ---------------------------------------------------------------------------
// @Injectable

/** Options of `@Injectable()` */
export interface InjectableOptions {
    /**
     * `'root'` (or `'any'`): the class is created in the root injector on first
     * use, without being listed in any providers array.
     */
    providedIn?: 'root' | 'any' | 'platform' | null
    /** Explicit dependencies, for environments that do not emit decorator metadata */
    deps?: any[]
    useClass?: Type
    useExisting?: ProviderToken
    useValue?: any
    /** Builds the instance of a `providedIn` class instead of its constructor; `deps` are its arguments */
    useFactory?: (...args: any[]) => any
}

const injectableMeta = new WeakMap<object, InjectableOptions>()

/** Marks a class as constructible by the injector, same as Angular's `@Injectable` */
export function Injectable (options?: InjectableOptions): <T extends Function>(target: T) => T | void {
    return target => {
        injectableMeta.set(target, options ?? {})
        return target
    }
}

export function getInjectableOptions (cls: unknown): InjectableOptions | undefined {
    return typeof cls === 'function' ? injectableMeta.get(cls) : undefined
}

export function isInjectable (cls: unknown): boolean {
    return getInjectableOptions(cls) !== undefined
}

// ---------------------------------------------------------------------------
// Dependency resolution

const INHERITED_CLASS = /^class\s+[\w$]*\s*extends\s+[^{]+\{/
const INHERITED_CLASS_WITH_CTOR = /^class\s+[\w$]*\s*extends\s+[^{]+\{[\s\S]*\bconstructor\s*\(/
// constructors synthesized for field initializers: TypeScript's `constructor() { super(...arguments) }`
// and Oxc's `constructor(..._args) { super(..._args) }`
const INHERITED_CLASS_WITH_DELEGATE_CTOR = /^class\s+[\w$]*\s*extends\s+[^{]+\{[\s\S]*\bconstructor\s*\(\)\s*\{[^}]*super\(\.\.\.arguments\)/
const INHERITED_CLASS_WITH_REST_DELEGATE_CTOR = /^class\s+[\w$]*\s*extends\s+[^{]+\{\s*constructor\s*\(\s*\.\.\.([\w$]+)\s*\)\s*\{\s*super\(\s*\.\.\.\1\s*\)/

/** True when a subclass has no constructor of its own and takes its parent's parameters */
function delegatesToParentConstructor (cls: Function): boolean {
    const source = Function.prototype.toString.call(cls)
    return INHERITED_CLASS.test(source) && !INHERITED_CLASS_WITH_CTOR.test(source)
        || INHERITED_CLASS_WITH_DELEGATE_CTOR.test(source)
        || INHERITED_CLASS_WITH_REST_DELEGATE_CTOR.test(source)
}

/**
 * Converts one `deps` entry (`Token`, or `[new Optional(), new Inject(Token)]`,
 * or `[InjectFlags.Optional, Token]`) into a `Dependency`.
 */
export function dependencyFromDepsEntry (entry: unknown): Dependency {
    const dep: Dependency = { token: undefined as any, optional: false, self: false, skipSelf: false }
    const parts = Array.isArray(entry) ? entry : [entry]
    for (const part of parts) {
        applyAnnotation(dep, part)
    }
    if (dep.token === undefined) {
        throw new Error(`Invalid dependency: ${String(entry)}`)
    }
    return dep
}

function applyAnnotation (dep: Dependency, part: any): void {
    if (part instanceof (Inject as any)) {
        dep.token = resolveForwardRef(part.token)
    } else if (part instanceof (Optional as any)) {
        dep.optional = true
    } else if (part instanceof (Self as any) || part instanceof (Host as any)) {
        dep.self = true
    } else if (part instanceof (SkipSelf as any)) {
        dep.skipSelf = true
    } else if (typeof part === 'number') {
        const flags = normalizeInjectOptions(part)
        dep.optional ||= !!flags.optional
        dep.self ||= !!flags.self
        dep.skipSelf ||= !!flags.skipSelf
    } else {
        dep.token = resolveForwardRef(part)
    }
}

const depsCache = new WeakMap<object, Dependency[]>()

/** Constructor dependencies of a class, from `@Inject`/`@Optional` and `design:paramtypes` */
export function getConstructorDependencies (cls: Type): Dependency[] {
    let deps = depsCache.get(cls)
    if (deps) {
        return deps
    }
    deps = computeConstructorDependencies(cls)
    depsCache.set(cls, deps)
    return deps
}

function computeConstructorDependencies (cls: Type): Dependency[] {
    const explicit = getInjectableOptions(cls)?.deps
    if (explicit && !getInjectableOptions(cls)?.useFactory) {
        return explicit.map(dependencyFromDepsEntry)
    }

    const paramTypes = getOwnParamTypes(cls)
    const annotations = paramAnnotations.get(cls) ?? []

    // Oxc emits an empty `design:paramtypes` for decorated classes without a
    // constructor of their own; TypeScript emits nothing. Both mean "inherit".
    if (!paramTypes?.length && annotations.length === 0) {
        const parent = Object.getPrototypeOf(cls)
        if (parent && parent !== Function.prototype && delegatesToParentConstructor(cls)) {
            return getConstructorDependencies(parent)
        }
        if (cls.length === 0) {
            return []
        }
        throw new Error(
            `Cannot resolve the constructor parameters of ${stringifyToken(cls)}: no decorator metadata. ` +
            'Decorate it with @Injectable() and compile with emitDecoratorMetadata, or pass `deps`.',
        )
    }

    const count = Math.max(paramTypes?.length ?? 0, annotations.length, cls.length)
    const result: Dependency[] = []
    for (let i = 0; i < count; i++) {
        const dep: Dependency = { token: undefined as any, optional: false, self: false, skipSelf: false }
        const type = paramTypes?.[i]
        if (type !== undefined && type !== Object) {
            dep.token = type as ProviderToken
        }
        for (const annotation of annotations[i] ?? []) {
            applyAnnotation(dep, annotation)
        }
        if (dep.token === undefined || dep.token === Object as any) {
            throw new Error(
                `Cannot resolve parameter #${i} of ${stringifyToken(cls)}: its type is an interface or unknown. ` +
                'Use @Inject(token).',
            )
        }
        result.push(dep)
    }
    return result
}
