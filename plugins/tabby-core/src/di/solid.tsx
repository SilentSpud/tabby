import { createContext, onCleanup, runWithOwner, untrack, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { InjectOptions } from './decorators'
import { Injector, THROW_IF_NOT_FOUND, setInjectionHooks } from './injector'
import { Provider } from './provider'
import { ProviderToken } from './token'

const InjectorContext = createContext<Injector | null>(null)

setInjectionHooks({
    // `inject()` in a component body reads the nearest <InjectorProvider>
    fallback: () => {
        try {
            return useContext(InjectorContext)
        } catch {
            return null
        }
    },
    // Services must not be owned by whichever component asked for them first,
    // and their constructors may write signals.
    wrapInstantiation: create => runWithOwner(null, create),
})

/** Either an existing injector (`value`) or `providers` for a child of the surrounding one */
export type InjectorProviderProps = {
    children?: JSX.Element
} & ({
    /** Injector to expose to the subtree */
    value: Injector
    providers?: undefined
} | {
    value?: undefined
    /**
     * Creates a child of the surrounding injector with these providers for
     * the subtree (Angular's component `providers: [...]`). The child is
     * destroyed with the subtree.
     */
    providers: Provider[]
    name?: string
})

/**
 * Makes an injector available to `inject()` / `useService()` in the subtree.
 *
 * ```tsx
 * render(() => <InjectorProvider value={injector}><App /></InjectorProvider>, root)
 * <InjectorProvider providers={[{ provide: TabContext, useValue: tab }]}>...</InjectorProvider>
 * ```
 */
export function InjectorProvider (props: InjectorProviderProps): JSX.Element {
    // The injector is fixed for the lifetime of the subtree: an intentional one-time read.
    let injector = untrack(() => props.value)
    if (!injector) {
        const parent = useContext(InjectorContext)
        if (!parent) {
            throw new Error('<InjectorProvider providers> needs a parent <InjectorProvider value>')
        }
        const child = parent.createChild(untrack(() => props.providers ?? []), untrack(() => (props as any).name))
        onCleanup(() => child.destroy())
        injector = child
    }
    return <InjectorContext value={injector}>{props.children}</InjectorContext>
}

/** The injector of the surrounding `<InjectorProvider>`. Call in a component body. */
export function useInjector (): Injector {
    const injector = useContext(InjectorContext)
    if (!injector) {
        throw new Error('useInjector(): no <InjectorProvider> above this component')
    }
    return injector
}

/**
 * Service lookup for components; same as `inject(token)` but always reads
 * the component context. Call it in the component body, not in handlers.
 */
export function useService<T> (token: ProviderToken<T>): T
export function useService<T> (token: ProviderToken<T>, options: InjectOptions & { optional: true }): T | null
export function useService<T> (token: ProviderToken<T>, options?: InjectOptions): T | null {
    return useInjector().get(token, options?.optional ? null : THROW_IF_NOT_FOUND as any, options)
}

/** All instances of a (multi) token, for components */
export function useServices<T> (token: ProviderToken<T>): T[] {
    return useInjector().getAll(token)
}
