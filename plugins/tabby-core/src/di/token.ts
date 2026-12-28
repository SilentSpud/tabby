/* eslint-disable @typescript-eslint/no-unsafe-function-type */

/** A concrete class */
export interface Type<T = any> extends Function {
    new (...args: any[]): T
}

/** An abstract class, used as a token (e.g. `ConfigProvider`) */
export interface AbstractType<T = any> extends Function {
    prototype: T
}

/**
 * Anything that can be asked for: a class, an abstract class, an
 * `InjectionToken` or (for compatibility with existing code such as
 * `BOOTSTRAP_DATA`) a string.
 */
export type ProviderToken<T = any> = Type<T> | AbstractType<T> | InjectionToken<T> | string

/** Makes an `InjectionToken` provide itself without being listed in providers */
export interface InjectionTokenOptions<T> {
    /** `'root'` registers `factory` in the root injector on first use */
    providedIn?: 'root' | 'any' | null
    /** Creates the value; used only together with `providedIn` */
    factory?: () => T
}

/**
 * Token for values that have no class of their own, same as Angular's.
 *
 * ```ts
 * export const SIDEBAR_PANEL = new InjectionToken<Panel>('SIDEBAR_PANEL')
 * { provide: SIDEBAR_PANEL, useValue: panel }
 * ```
 */
export class InjectionToken<T> {
    /** @internal phantom field that keeps `T` in the structural type */
    readonly __type?: T
    readonly options?: InjectionTokenOptions<T>

    constructor (readonly description: string, options?: InjectionTokenOptions<T>) {
        this.options = options
    }

    /** Names the token in error messages */
    toString (): string {
        return `InjectionToken ${this.description}`
    }
}

const FORWARD_REF = Symbol('tabby.forwardRef')

export interface ForwardRefFn<T> {
    (): T
    [FORWARD_REF]: true
}

/** Refers to a class that is not yet defined at decoration time */
export function forwardRef<T> (fn: () => T): T {
    (fn as ForwardRefFn<T>)[FORWARD_REF] = true
    return fn as unknown as T
}

/** Unwraps a `forwardRef()`; other values pass through */
export function resolveForwardRef<T> (value: T): T {
    if (typeof value === 'function' && (value as any)[FORWARD_REF]) {
        return (value as unknown as () => T)()
    }
    return value
}

export function stringifyToken (token: unknown): string {
    if (typeof token === 'string') {
        return `'${token}'`
    }
    if (typeof token === 'function') {
        return token.name || 'anonymous class'
    }
    if (token instanceof InjectionToken) {
        return token.toString()
    }
    return String(token)
}
