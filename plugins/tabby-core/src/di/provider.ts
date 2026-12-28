import { AbstractType, ProviderToken, Type, resolveForwardRef, stringifyToken } from './token'

interface BaseProvider<T> {
    provide: ProviderToken<T>
    /** Several providers of a multi token are collected into an array */
    multi?: boolean
}

/** Provides a token with an instance of `useClass` */
export interface ClassProvider<T = any> extends BaseProvider<T> {
    useClass: Type<T>
    /** Explicit constructor dependencies, overriding decorator metadata */
    deps?: any[]
}

/** Provides a token with a ready-made value */
export interface ValueProvider<T = any> extends BaseProvider<T> {
    useValue: T
}

/** Provides a token with what `useFactory` returns */
export interface FactoryProvider<T = any> extends BaseProvider<T> {
    /** Called once per injector, in an injection context, with the resolved `deps` */
    useFactory: (...args: any[]) => T
    deps?: any[]
}

/** Aliases a token to another one, sharing its instance */
export interface ExistingProvider<T = any> extends BaseProvider<T> {
    useExisting: ProviderToken<T>
}

/** `{ provide: X }` alone, or a bare class: the token is constructed as is */
export interface ConstructorProvider<T = any> extends BaseProvider<T> {
    provide: Type<T>
    deps?: any[]
}

/** Any of the object forms of a provider */
export type StaticProvider = ClassProvider | ValueProvider | FactoryProvider | ExistingProvider | ConstructorProvider

/** A provider, a bare class, or a (nested) array of them, as in Angular */
export type Provider = Type | StaticProvider | Provider[]

/** Normalized provider record */
export type NormalizedProvider =
    | { kind: 'class', provide: ProviderToken, multi: boolean, useClass: Type, deps?: any[], source: unknown }
    | { kind: 'value', provide: ProviderToken, multi: boolean, useValue: unknown, source: unknown }
    | { kind: 'factory', provide: ProviderToken, multi: boolean, useFactory: (...args: any[]) => unknown, deps?: any[], source: unknown }
    | { kind: 'existing', provide: ProviderToken, multi: boolean, useExisting: ProviderToken, source: unknown }

export function flattenProviders (providers: Provider[] | undefined, out: (Type | StaticProvider)[] = []): (Type | StaticProvider)[] {
    for (const p of providers ?? []) {
        if (Array.isArray(p)) {
            flattenProviders(p, out)
        } else if (p) {
            out.push(p)
        }
    }
    return out
}

export function normalizeProvider (p: Type | StaticProvider): NormalizedProvider {
    if (typeof p === 'function') {
        return { kind: 'class', provide: p, multi: false, useClass: p, source: p }
    }
    if (typeof p !== 'object' || !('provide' in p)) {
        throw new Error(`Invalid provider: ${String(p)}`)
    }
    const provide = resolveForwardRef(p.provide)
    const multi = !!p.multi
    if ('useValue' in p) {
        return { kind: 'value', provide, multi, useValue: p.useValue, source: p }
    }
    if ('useFactory' in p) {
        return { kind: 'factory', provide, multi, useFactory: p.useFactory, deps: p.deps, source: p }
    }
    if ('useExisting' in p) {
        return { kind: 'existing', provide, multi, useExisting: resolveForwardRef(p.useExisting), source: p }
    }
    if ('useClass' in p) {
        return { kind: 'class', provide, multi, useClass: resolveForwardRef(p.useClass), deps: p.deps, source: p }
    }
    if (typeof provide === 'function') {
        return { kind: 'class', provide, multi, useClass: provide as Type, deps: (p as ConstructorProvider).deps, source: p }
    }
    throw new Error(`Provider for ${stringifyToken(provide)} has no useClass, useValue, useFactory or useExisting`)
}

/** The class a provider contributes, used to attribute services to plugins */
export function providedClass (p: Type | StaticProvider): AbstractType | undefined {
    if (typeof p === 'function') {
        return p
    }
    const n = normalizeProvider(p)
    if (n.kind === 'class') {
        return n.useClass
    }
    if (n.kind === 'existing' && typeof n.useExisting === 'function') {
        return n.useExisting as AbstractType
    }
    return undefined
}
