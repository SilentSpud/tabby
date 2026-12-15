import { Version } from 'tabby-core'

/** A piece of state that views track and logic reads back synchronously */
export interface Field<T> {
    /** The value, tracked when read inside a Solid computation */
    (): T
    set (value: T): void
    /** The value, untracked */
    peek (): T
}

/**
 * A signal whose read after a write sees the write.
 *
 * Solid 2 stages signal writes until the next flush, and the sidebar's logic
 * often writes a field and reads it back in the same handler. The value lives
 * here; tabby-core's `Version` only notifies.
 */
export function field<T> (initial: T, equals: (a: T, b: T) => boolean = Object.is): Field<T> {
    let value = initial
    const version = new Version()
    const read = (() => {
        version.track()
        return value
    }) as Field<T>
    read.set = next => {
        if (!equals(value, next)) {
            value = next
            version.bump()
        }
    }
    read.peek = () => value
    return read
}

/** Same entries, compared by `same` */
export function sameMap<K, V> (a: Map<K, V>, b: Map<K, V>, same: (x: V, y: V) => boolean = Object.is): boolean {
    if (a.size !== b.size) {
        return false
    }
    for (const [key, value] of a) {
        if (!b.has(key) || !same(value, b.get(key)!)) {
            return false
        }
    }
    return true
}

export const sameSet = <T>(a: Set<T>, b: Set<T>): boolean => a.size === b.size && [...a].every(x => b.has(x))
