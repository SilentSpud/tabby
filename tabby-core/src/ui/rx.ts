import { Accessor, createEffect, createMemo, createSignal, from, onCleanup } from 'solid-js'
import type { Observable } from 'rxjs'

type Source<T> = Observable<T> | (() => Observable<T> | null | undefined)

/**
 * Reads an RxJS observable as a Solid accessor (replaces the `| async` pipe
 * and manual `subscribe()` + `ngOnDestroy` in components).
 *
 * With `initial`, the accessor answers `initial` until the first emission and
 * never suspends. Without it, the read is pending until the first value, so
 * place it under `<Loading>` (or use an observable that emits synchronously,
 * such as a `BehaviorSubject`).
 *
 * Pass a function to switch observables reactively:
 * `useObservable(() => service.status$(props.id), null)`.
 * The subscription is closed when the owner (component) is disposed.
 *
 * Note: Solid 2 `from()` is an AsyncIterable, so emissions after the first
 * reach the accessor on a microtask, not synchronously inside `next()`. In
 * tests, `await settle()` after pushing a value.
 */
export function useObservable<T> (source: Source<T>, initial: T): Accessor<T>
export function useObservable<T> (source: Source<T>): Accessor<T>
export function useObservable<T> (source: Source<T>, ...rest: [T?]): Accessor<T> {
    const observable = () => typeof source === 'function' && !isObservable(source) ? (source as () => Observable<T>)() : source as Observable<T>
    const compute = () => {
        const obs = observable()
        if (!obs) {
            return rest[0] as T
        }
        return from<T>(obs)
    }
    if (rest.length) {
        return createMemo<T>(compute as any, { loadingValue: rest[0] as T })
    }
    return createMemo<T>(compute as any)
}

/**
 * Subscribes for the lifetime of the current owner and runs `next` for every
 * value (for side effects such as `config.changed$.subscribe(...)` in a
 * component). Returns nothing; the subscription ends on disposal.
 */
export function useSubscription<T> (source: Observable<T> | (() => Observable<T> | null | undefined), next: (value: T) => void): void {
    createEffect(
        () => typeof source === 'function' && !isObservable(source) ? (source as () => Observable<T>)() : source as Observable<T>,
        obs => {
            if (!obs) {
                return
            }
            const subscription = obs.subscribe(next)
            return () => subscription.unsubscribe()
        },
    )
}

function isObservable (x: unknown): x is Observable<unknown> {
    return !!x && typeof (x as any).subscribe === 'function'
}

/**
 * A signal that changes every `ms` milliseconds while the owner lives.
 * Read it in an expression to re-evaluate that expression periodically:
 * the replacement for Angular change detection picking up mutations of
 * plain objects (e.g. `FileTransfer` progress) on every zone tick.
 *
 * ```tsx
 * const tick = useTicker(500)
 * <span>{(tick(), transfer.getCompletedBytes())}</span>
 * ```
 */
export function useTicker (ms: number): Accessor<number> {
    const [tick, setTick] = createSignal(0)
    const id = setInterval(() => setTick(t => t + 1), ms)
    onCleanup(() => clearInterval(id))
    return tick
}
