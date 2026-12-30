import { loadNerdFontGlyphs } from 'tabby-core'
import mdiUrl from '@iconify-json/mdi/icons.json?url'
import tablerUrl from '@iconify-json/tabler/icons.json?url'
import dashboardIconsUrl from './dashboardIcons.json?url'

/** One searchable icon: `name` is matched against the user's query, `value` is what gets stored as profile/group `icon`. */
export interface PickerIcon {
    name: string
    value: string
    /**
     * Extra lowercase search terms matched in addition to `name`, but never
     * shown anywhere (dashboard-icons' upstream aliases, e.g. "claude"/
     * "claude-ai" for the "anthropic" logo). `undefined` for every other
     * source — Nerd Font and Iconify names are the only term they offer.
     */
    searchTerms?: string[]
    /**
     * Alternate renderings of the very same logical icon — dashboard-icons'
     * `-light`/`-dark` palettes, occasionally alongside its own unsuffixed
     * "default" file (see src/dashboardIcons.PROVENANCE.md). `value` above
     * already holds the preferred one (`default`, then `light`, then `dark`) so a
     * plain click keeps working exactly like every other picker entry;
     * `variants` only adds the option to pick a *different* one instead.
     * `undefined`/single-entry when the icon has nothing else to offer —
     * every other source never sets this at all.
     */
    variants?: { key: 'default'|'light'|'dark', value: string }[]
}

interface DashboardIconEntry {
    aliases: string[]
    /** Keyed by variant, ordered default/light/dark by the vendoring script — at least one is always present. */
    variants: Partial<Record<'default'|'light'|'dark', string>>
}

interface IconifyIconSet {
    prefix: string
    width: number
    height: number
    icons: Record<string, { body: string, width?: number, height?: number }>
}

/**
 * Iconify (iconify.design) per-collection npm packages ship each icon's SVG
 * body pre-extracted, MIT/Apache-2.0 licensed, entirely offline (no live
 * lookup against iconify's site or any third party) — see
 * THIRD-PARTY-NOTICES.md. These are bundled data we control, not
 * user-supplied input, so unlike a pasted custom SVG (svgSanitizer.ts) they
 * are used as-is: sanitizing ~14k bundled icons through DOMPurify at
 * startup would be a real (multi-second) cost for no security benefit.
 */
function iconifyEntries (data: IconifyIconSet): PickerIcon[] {
    return Object.entries(data.icons).map(([name, icon]) => ({
        name: `${data.prefix}:${name}`,
        value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${icon.width ?? data.width} ${icon.height ?? data.height}">${icon.body}</svg>`,
    }))
}

/**
 * dashboard-icons (homarr-labs/dashboard-icons, Apache-2.0, see
 * THIRD-PARTY-NOTICES.md) — logos of self-hosted services, vendored offline
 * by scripts/vendor-dashboard-icons.ts into src/dashboardIcons.json (see the
 * generated src/dashboardIcons.PROVENANCE.md for the exact upstream commit,
 * cap applied and counts). Same "bundled data we control" reasoning as
 * iconifyEntries() above: no DOMPurify pass here, the vendoring script
 * already stripped scripts/comments/prologs once at generation time.
 */
function dashboardIconEntries (data: Record<string, DashboardIconEntry>): PickerIcon[] {
    return Object.entries(data).map(([name, entry]) => {
        const variantKeys = (['default', 'light', 'dark'] as const).filter(k => entry.variants[k])
        const variants = variantKeys.length > 1
            ? variantKeys.map(key => ({ key, value: entry.variants[key]! }))
            : undefined
        return {
            name: `dashboard:${name}`,
            value: entry.variants[variantKeys[0]]!,
            searchTerms: entry.aliases.length ? entry.aliases : undefined,
            variants,
        }
    })
}

/** `icons`: Nerd Font, MDI and Tabler; `logos`: dashboard-icons, 12 MB on its own, loaded only when chosen */
export type IconSource = 'icons'|'logos'

const loads = new Map<IconSource, Promise<PickerIcon[]>>()

/**
 * Fetched as plain assets rather than imported as JSON modules: a module stays
 * in memory for the session, the fetched text is collected once indexed. They
 * still travel inside the package, since `@iconify-json/*` are devDependencies
 * and dashboard-icons is vendored (see above).
 */
async function fetchJson (url: string): Promise<any> {
    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(`${url}: HTTP ${response.status}`)
    }
    return response.json()
}

async function loadSource (source: IconSource): Promise<PickerIcon[]> {
    if (source === 'logos') {
        return dashboardIconEntries(await fetchJson(dashboardIconsUrl))
    }
    const [glyphs, mdi, tabler] = await Promise.all([loadNerdFontGlyphs(), fetchJson(mdiUrl), fetchJson(tablerUrl)])
    return [
        ...glyphs.map(g => ({ name: `nf-${g.name}`, value: `nf nf-${g.name}` })),
        ...iconifyEntries(mdi),
        ...iconifyEntries(tabler),
    ]
}

/**
 * One source's entries, sorted by name; loaded on the first search of it, and
 * the promise is the cache so concurrent searches share one load. A failed
 * load is retried by the next search.
 */
export function loadIconEntries (source: IconSource): Promise<PickerIcon[]> {
    let entries = loads.get(source)
    if (!entries) {
        // Plain comparison: localeCompare over tens of thousands of names takes seconds
        entries = loadSource(source).then(list => list.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        entries.catch(() => loads.delete(source))
        loads.set(source, entries)
    }
    return entries
}
