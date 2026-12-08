/**
 * Minimal `Reflect.metadata` / `Reflect.getMetadata` support.
 *
 * TypeScript (and Oxc in Vite) emit `__metadata("design:paramtypes", [...])`
 * for decorated classes, which only records anything when `Reflect.metadata`
 * exists. Angular pulled in core-js' reflect-metadata polyfill for that; this
 * module installs a tiny compatible implementation unless one is already
 * present. It must be evaluated before any decorated class, which is
 * guaranteed because the decorators themselves import it.
 */

type MetadataMap = Map<unknown, unknown>

const store = new WeakMap<object, Map<string | symbol | undefined, MetadataMap>>()

function getMap (target: object, key: string | symbol | undefined, create: boolean): MetadataMap | undefined {
    let byKey = store.get(target)
    if (!byKey) {
        if (!create) {
            return undefined
        }
        byKey = new Map()
        store.set(target, byKey)
    }
    let map = byKey.get(key)
    if (!map && create) {
        map = new Map()
        byKey.set(key, map)
    }
    return map
}

function defineMetadata (metadataKey: unknown, value: unknown, target: object, propertyKey?: string | symbol): void {
    getMap(target, propertyKey, true)!.set(metadataKey, value)
}

function getOwnMetadata (metadataKey: unknown, target: object, propertyKey?: string | symbol): unknown {
    return getMap(target, propertyKey, false)?.get(metadataKey)
}

function hasOwnMetadata (metadataKey: unknown, target: object, propertyKey?: string | symbol): boolean {
    return getMap(target, propertyKey, false)?.has(metadataKey) ?? false
}

function getMetadata (metadataKey: unknown, target: object, propertyKey?: string | symbol): unknown {
    let current: object | null = target
    while (current) {
        const map = getMap(current, propertyKey, false)
        if (map?.has(metadataKey)) {
            return map.get(metadataKey)
        }
        current = Object.getPrototypeOf(current)
    }
    return undefined
}

function metadata (metadataKey: unknown, value: unknown) {
    return (target: object, propertyKey?: string | symbol): void => {
        defineMetadata(metadataKey, value, target, propertyKey)
    }
}

const R = Reflect as any
if (typeof R.metadata !== 'function' || typeof R.getOwnMetadata !== 'function') {
    R.metadata = metadata
    R.defineMetadata = defineMetadata
    R.getMetadata = getMetadata
    R.getOwnMetadata = getOwnMetadata
    R.hasOwnMetadata = hasOwnMetadata
}

/** Own `design:paramtypes` of a class, if the compiler emitted them */
export function getOwnParamTypes (cls: object): unknown[] | undefined {
    return R.getOwnMetadata('design:paramtypes', cls) as unknown[] | undefined
}
