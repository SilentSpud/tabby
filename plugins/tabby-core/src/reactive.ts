/**
 * Small reactivity helpers for plain service and model classes (no Angular
 * zones, no change detection). See CONTRACTS.md "Views and tabs".
 */
import { createSignal } from 'solid-js'
import { Subject } from 'rxjs'

/**
 * A version counter that makes plain mutable state readable from Solid
 * computations: getters call `track()`, mutators call `bump()`.
 *
 * - `bump()` may be called from anywhere, including component bodies and
 *   computations (the signal is created with `ownedWrite`), so services can be
 *   driven from views without tripping Solid 2's owned-scope write check.
 * - Reads outside a tracking scope cost one function call and do nothing.
 * - The counter is not the value: getters always return the current plain
 *   state, so imperative code sees writes immediately (Solid 2 stages signal
 *   writes until the next flush, which does not matter here).
 */
export class Version {
    private read: () => number
    private write: (v: number) => void
    private value = 0

    constructor (name?: string) {
        const [read, write] = createSignal(0, { ownedWrite: true, equals: false, name })
        this.read = read
        this.write = write
    }

    /** Makes the current Solid computation re-run after the next {@link bump}. */
    track (): void {
        this.read()
    }

    /** Signals that the state behind this version changed. */
    bump (): void {
        this.value++
        this.write(this.value)
    }
}

/**
 * Replacement for Angular's `EventEmitter`: an RxJS `Subject` with `emit()`.
 * Kept for plugin code that used `@Output() x = new EventEmitter()` outside
 * of components and for deprecated service fields.
 */
export class EventEmitter<T = void> extends Subject<T> {
    /** Same as `next`. */
    emit (value: T): void {
        this.next(value)
    }
}
