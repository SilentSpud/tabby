import * as yaml from 'js-yaml'

/** Top-level keys that are never offered: bookkeeping, or plugin names that mean nothing here */
const SKIPPED = new Set(['version', 'encrypted', 'profiles', 'groups', 'pluginBlacklist', 'providerBlacklist', 'electronImportOffered'])

/** The key collecting top-level scalars (language, welcome tab, ...) into one section */
export const GENERAL_SECTION = '__general'

export interface ImportProfile {
    /** Position in the source's `profiles` */
    index: number
    name: string
    type: string
    groupName: string
}

export interface ImportSection {
    key: string
    /** Keys of the source this section copies */
    keys: string[]
}

export interface ElectronConfig {
    /** Decrypted and migrated */
    store: Record<string, any>
    profiles: ImportProfile[]
    sections: ImportSection[]
}

/** Parses the source YAML; `encrypted` tells the caller to decrypt `store` before `describe()` */
export function parseElectronConfig (text: string): Record<string, any> {
    const store = yaml.load(text)
    return store && typeof store === 'object' && !Array.isArray(store) ? store as Record<string, any> : {}
}

/** Rewrites the Font Awesome icons of the source's profiles and groups that the bundled Nerd Font has */
export function convertElectronIcons (store: Record<string, any>, convert: (icon: string) => string): void {
    for (const key of ['profiles', 'groups']) {
        for (const item of Array.isArray(store[key]) ? store[key] : []) {
            if (typeof item?.icon === 'string') {
                item.icon = convert(item.icon)
            }
        }
    }
}

export function describeElectronConfig (store: Record<string, any>): ElectronConfig {
    const groups = new Map<string, string>()
    for (const g of Array.isArray(store.groups) ? store.groups : []) {
        if (g?.id) {
            groups.set(g.id, g.name ?? '')
        }
    }
    const profiles = (Array.isArray(store.profiles) ? store.profiles : [])
        .map((p, index): ImportProfile => ({
            index,
            name: p?.name ?? '',
            type: p?.type ?? '',
            groupName: (p?.group && groups.get(p.group)) ?? '',
        }))
        .filter(p => p.name || p.type)
    const sections: ImportSection[] = []
    const general: string[] = []
    for (const [key, value] of Object.entries(store)) {
        if (SKIPPED.has(key) || value === undefined || value === null) {
            continue
        }
        if (typeof value === 'object' && !Array.isArray(value)) {
            sections.push({ key, keys: [key] })
        } else {
            general.push(key)
        }
    }
    if (general.length) {
        sections.unshift({ key: GENERAL_SECTION, keys: general })
    }
    return { store, profiles, sections }
}

function isPlainObject (x: unknown): x is Record<string, any> {
    return !!x && typeof x === 'object' && !Array.isArray(x)
}

/** The source wins; arrays (hotkey lists, colour schemes) are taken whole */
function mergeInto (target: unknown, source: unknown): unknown {
    if (!isPlainObject(target) || !isPlainObject(source)) {
        return structuredClone(source)
    }
    const out = { ...target }
    for (const [k, v] of Object.entries(source)) {
        out[k] = mergeInto(out[k], v)
    }
    return out
}

export interface ImportSelection {
    profiles: Set<number>
    sections: Set<string>
}

/**
 * The current config with the chosen parts of the source merged in. Profiles with an id already
 * present replace it; a profile's folder comes along when this config lacks it.
 */
export function applyElectronImport (current: Record<string, any>, source: ElectronConfig, selection: ImportSelection): Record<string, any> {
    const result = structuredClone(current)
    const src = source.store

    const chosen = (src.profiles ?? []).filter((_: unknown, i: number) => selection.profiles.has(i))
    if (chosen.length) {
        const profiles: any[] = result.profiles = Array.isArray(result.profiles) ? result.profiles : []
        for (const p of chosen) {
            const existing = p.id ? profiles.findIndex(x => x?.id === p.id) : -1
            if (existing >= 0) {
                profiles[existing] = structuredClone(p)
            } else {
                profiles.push(structuredClone(p))
            }
        }
        const groups: any[] = result.groups = Array.isArray(result.groups) ? result.groups : []
        const wanted = new Set(chosen.map(p => p.group).filter(Boolean))
        for (const g of Array.isArray(src.groups) ? src.groups : []) {
            if (wanted.has(g?.id) && !groups.some(x => x?.id === g.id)) {
                groups.push(structuredClone(g))
            }
        }
    }

    for (const section of source.sections) {
        if (!selection.sections.has(section.key)) {
            continue
        }
        for (const key of section.keys) {
            // A vault is one encrypted blob: merging two would corrupt both
            result[key] = key === 'vault' ? structuredClone(src[key]) : mergeInto(result[key], src[key])
        }
    }
    return result
}
