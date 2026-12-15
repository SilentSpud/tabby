/**
 * Per-setting config sync: the changes between two config documents, applied the way the sync server's
 * `PATCH /api/1/configs/<id>/settings` applies them (`web/crates/core/src/setting_changes.rs`), and a
 * three-way merge of a remote document into the local one.
 */

/** An object key, or the element of a list whose `id` field is this */
export type PathSegment = string | { id: string }

export type Change =
    | { path: PathSegment[], value: unknown }
    | { path: PathSegment[], delete: true }

/** A change that couldn't be applied; `index` is its position in the list */
export class ChangeError extends Error {
    constructor (readonly index: number, message: string) {
        super(`Change ${index}: ${message}`)
    }
}

type Doc = Record<string, unknown>

export function isPlainObject (value: unknown): value is Doc {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
}

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key)

/** Assignment that keeps `__proto__` an ordinary key, as js-yaml does */
function setKey (obj: Doc, key: string, value: unknown): void {
    if (key === '__proto__') {
        Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
    } else {
        obj[key] = value
    }
}

/** Own keys whose value isn't `undefined`, which serializes to nothing */
function keys (obj: Doc): string[] {
    return Object.keys(obj).filter(k => obj[k] !== undefined)
}

export function deepEqual (a: unknown, b: unknown): boolean {
    if (a === b) {
        return true
    }
    if (a instanceof Date && b instanceof Date) {
        return a.getTime() === b.getTime()
    }
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]))
    }
    if (isPlainObject(a) && isPlainObject(b)) {
        const ka = keys(a)
        return ka.length === keys(b).length && ka.every(k => hasOwn(b, k) && deepEqual(a[k], b[k]))
    }
    return Number.isNaN(a) && Number.isNaN(b)
}

function clone<T> (value: T): T {
    if (Array.isArray(value)) {
        return value.map(clone) as T
    }
    if (value instanceof Date) {
        return new Date(value.getTime()) as T
    }
    if (isPlainObject(value)) {
        const result: Doc = {}
        for (const k of keys(value)) {
            setKey(result, k, clone(value[k]))
        }
        return result as T
    }
    return value
}

/** Items by id when every item is an object with a unique string `id`; an empty list qualifies */
function itemsById (list: unknown[]): Map<string, Doc>|null {
    const byId = new Map<string, Doc>()
    for (const item of list) {
        if (!isPlainObject(item) || typeof item.id !== 'string' || byId.has(item.id)) {
            return null
        }
        byId.set(item.id, item)
    }
    return byId
}

export interface DiffOptions {
    /** Top-level keys whose value only makes sense whole, such as the vault (its salt, IV and ciphertext) */
    atomic?: string[]
}

function diffValue (base: unknown, next: unknown, path: PathSegment[], out: Change[], options: DiffOptions): void {
    if (deepEqual(base, next)) {
        return
    }
    const whole = path.length === 1 && options.atomic?.includes(path[0] as string)
    if (whole) {
        out.push({ path, value: clone(next) })
        return
    }
    if (isPlainObject(base) && isPlainObject(next)) {
        for (const k of keys(base)) {
            if (!hasOwn(next, k) || next[k] === undefined) {
                out.push({ path: [...path, k], delete: true })
            }
        }
        for (const k of keys(next)) {
            if (!hasOwn(base, k) || base[k] === undefined) {
                out.push({ path: [...path, k], value: clone(next[k]) })
            } else {
                diffValue(base[k], next[k], [...path, k], out, options)
            }
        }
        return
    }
    if (Array.isArray(base) && Array.isArray(next)) {
        const before = itemsById(base)
        const after = itemsById(next)
        if (before && after) {
            for (const id of before.keys()) {
                if (!after.has(id)) {
                    out.push({ path: [...path, { id }], delete: true })
                }
            }
            for (const [id, item] of after) {
                if (!before.has(id) || !deepEqual(before.get(id), item)) {
                    out.push({ path: [...path, { id }], value: clone(item) })
                }
            }
            return
        }
    }
    out.push({ path, value: clone(next) })
}

/**
 * What turns `base` into `next`: objects key by key, lists of objects with unique `id`s item by item (a
 * reordering alone is no change), anything else replaced whole.
 */
export function diffSettings (base: unknown, next: unknown, options: DiffOptions = {}): Change[] {
    const out: Change[] = []
    diffValue(isPlainObject(base) ? base : {}, isPlainObject(next) ? next : {}, [], out, options)
    return out
}

function findById (list: unknown[], id: string): number {
    return list.findIndex(item => isPlainObject(item) && item.id === id)
}

/** Where each id first occurs in a list, for applying many changes to one document */
class IdIndex {
    private lists = new WeakMap<unknown[], Map<string, number>>()

    find (list: unknown[], id: string): number {
        let byId = this.lists.get(list)
        if (!byId) {
            byId = new Map()
            list.forEach((item, at) => {
                if (isPlainObject(item) && typeof item.id === 'string' && !byId!.has(item.id)) {
                    byId!.set(item.id, at)
                }
            })
            this.lists.set(list, byId)
        }
        return byId.get(id) ?? -1
    }

    pushed (list: unknown[]): void {
        const item = list[list.length - 1]
        const byId = this.lists.get(list)
        if (byId && isPlainObject(item) && typeof item.id === 'string' && !byId.has(item.id)) {
            byId.set(item.id, list.length - 1)
        }
    }

    forget (list: unknown[]): void {
        this.lists.delete(list)
    }
}

/**
 * `index` speeds up id lookups; `undo` collects what reverts the containers a set creates on its way, as a
 * change that then fails leaves them behind
 */
function applyOne (root: Doc, change: Change, index?: IdIndex, undo?: (() => void)[]): string|null {
    const find = (list: unknown[], id: string) => index ? index.find(list, id) : findById(list, id)
    const { path } = change
    if (!path.length) {
        return 'path must not be empty'
    }
    const create = !('delete' in change)
    const last = path[path.length - 1]
    let cur: unknown = root
    for (let n = 0; n < path.length - 1; n++) {
        const seg = path[n]
        const empty = () => typeof path[n + 1] === 'string' ? {} : []
        if (typeof seg === 'string') {
            if (!isPlainObject(cur)) {
                return `path segment ${n} is not inside an object`
            }
            let child = hasOwn(cur, seg) ? cur[seg] : undefined
            if (child === null || child === undefined) {
                // Missing or null: a set creates it, a delete through it has nothing to do
                if (!create) {
                    return null
                }
                child = empty()
                if (undo) {
                    const obj = cur
                    const had = hasOwn(obj, seg)
                    const previous = obj[seg]
                    undo.push(() => had ? setKey(obj, seg, previous) : delete obj[seg])
                }
                setKey(cur, seg, child)
            }
            cur = child
        } else {
            if (!Array.isArray(cur)) {
                return `path segment ${n} is not inside a list`
            }
            const at = find(cur, seg.id)
            if (at < 0) {
                if (!create) {
                    return null
                }
                const list = cur
                list.push({ id: seg.id })
                index?.pushed(list)
                undo?.push(() => {
                    list.pop()
                    index?.forget(list)
                })
                cur = list[list.length - 1]
            } else {
                cur = cur[at]
            }
        }
    }
    const n = path.length - 1
    if (typeof last === 'string') {
        if (!isPlainObject(cur)) {
            return `path segment ${n} is not inside an object`
        }
        if (create) {
            setKey(cur, last, clone((change as { value: unknown }).value))
        } else {
            delete cur[last]
        }
        return null
    }
    if (!Array.isArray(cur)) {
        return `path segment ${n} is not inside a list`
    }
    const at = find(cur, last.id)
    if (create) {
        const value = clone((change as { value: unknown }).value)
        if (at < 0) {
            cur.push(value)
            index?.pushed(cur)
        } else {
            cur[at] = value
            if (!isPlainObject(value) || value.id !== last.id) {
                index?.forget(cur)
            }
        }
    } else if (at >= 0) {
        cur.splice(at, 1)
        index?.forget(cur)
    }
    return null
}

/** `doc` with `changes` applied in order, as the sync server applies them; throws a `ChangeError` */
export function applyChanges<T> (doc: T, changes: Change[]): T {
    const root = clone(isPlainObject(doc) ? doc : {})
    changes.forEach((change, index) => {
        const problem = applyOne(root, change)
        if (problem) {
            throw new ChangeError(index, problem)
        }
    })
    return root as T
}

function sameSegment (a: PathSegment, b: PathSegment): boolean {
    return typeof a === 'string' || typeof b === 'string' ? a === b : a.id === b.id
}

/** Whether one path is the other or leads into it */
function overlaps (a: PathSegment[], b: PathSegment[]): boolean {
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i++) {
        if (!sameSegment(a[i], b[i])) {
            return false
        }
    }
    return true
}

/**
 * Three-way merge: what `remote` changed since `base` is applied to `local`, except where `local` changed too,
 * where local wins. `pendingLocal` is what the remote still lacks of `local`'s changes.
 */
export function mergeRemote<T> (base: T, local: T, remote: T, options: DiffOptions = {}): { merged: T, pendingLocal: Change[] } {
    const localPaths = diffSettings(base, local, options).map(c => c.path)
    // One copy changed in place: a copy per change made large merges quadratic
    const merged = clone(isPlainObject(local) ? local : {})
    const index = new IdIndex()
    for (const change of diffSettings(base, remote, options)) {
        if (localPaths.some(path => overlaps(path, change.path))) {
            continue
        }
        const undo: (() => void)[] = []
        if (applyOne(merged, change, index, undo)) {
            // Doesn't fit the local document's shape: the local side wins here too
            undo.reverse().forEach(fn => fn())
        }
    }
    return { merged: merged as T, pendingLocal: diffSettings(remote, merged, options) }
}
