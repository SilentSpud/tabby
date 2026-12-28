import { fuzzyMatch } from './fuzzy'

/** What a palette entry stands for, which also selects the palette mode listing it. */
export type CommandPaletteItemKind = 'command' | 'profile' | 'tab' | 'quick-connect'

/** One entry of the command palette */
export interface CommandPaletteItem {
    /** Stable across openings, so that recently used items can be found again */
    id: string
    kind: CommandPaletteItemKind
    label: string
    description?: string
    /** Shown beside the item, e.g. "Settings" or a profile's group */
    category?: string
    /** Extra search terms, not shown */
    keywords?: string[]
    /** Nerd Font classes or raw SVG, as for `ProfileIcon` */
    icon?: string
    color?: string
    /** The keystrokes of one binding, e.g. `['Ctrl-Shift-T']` */
    hotkey?: string[]
    /** A profile's type or a quick connect offer's provider: typing it as a prefix (`ssh user@host`) narrows to these */
    providerId?: string
    /** Not remembered among the recent items */
    transient?: boolean
    /** Gets the query as typed (without its prefix) */
    run: (query: string) => unknown
}

export type CommandPaletteMode = 'all' | 'command' | 'profile' | 'tab'

export interface CommandPaletteQuery {
    mode: CommandPaletteMode
    text: string
    /** Set by a `<provider id> ` prefix, e.g. `ssh ` */
    providerId?: string
}

export const COMMAND_PALETTE_PREFIXES: Record<string, CommandPaletteMode> = {
    '>': 'command',
    '@': 'profile',
    '#': 'tab',
}

/** Reads a mode prefix off the query: `>` commands, `@` profiles, `#` tabs, or a quick connect provider's id and a space */
export function parseCommandPaletteQuery (raw: string, providerIds: readonly string[] = []): CommandPaletteQuery {
    const mode = COMMAND_PALETTE_PREFIXES[raw[0]]
    if (mode) {
        return { mode, text: raw.slice(1).trim() }
    }
    const space = raw.indexOf(' ')
    if (space > 0) {
        const word = raw.slice(0, space).toLowerCase()
        if (providerIds.includes(word)) {
            return { mode: 'profile', text: raw.slice(space + 1).trim(), providerId: word }
        }
    }
    return { mode: 'all', text: raw.trim() }
}

export interface CommandPaletteEntry {
    item: CommandPaletteItem
    /** The label as displayed: quick connect items fill in the query */
    label: string
    /** Matched characters of `label` */
    positions: number[]
}

export interface CommandPaletteSection {
    /** `recent` or an item kind while browsing; `results` once there is search text */
    id: 'recent' | 'results' | CommandPaletteItemKind
    entries: CommandPaletteEntry[]
    /** Matches left out past the limit */
    more?: number
}

const KIND_ORDER: CommandPaletteItemKind[] = ['command', 'profile', 'tab', 'quick-connect']
const MODE_KINDS: Record<CommandPaletteMode, CommandPaletteItemKind[]> = {
    all: KIND_ORDER,
    command: ['command'],
    profile: ['profile', 'quick-connect'],
    tab: ['tab'],
}
const RECENT_BONUS = 6
const SECONDARY_FIELD_FACTOR = 0.5

function displayLabel (item: CommandPaletteItem, text: string): string {
    return item.kind === 'quick-connect' ? item.label.replace('%s', text) : item.label
}

/** Scores an item against one search term: on its label, else at half weight on its other text */
function matchTerm (item: CommandPaletteItem, term: string): { score: number, positions: number[] }|null {
    const label = fuzzyMatch(term, item.label)
    if (label) {
        return label
    }
    let best: number|null = null
    for (const text of [item.category, item.description, ...item.keywords ?? []]) {
        const match = text ? fuzzyMatch(term, text) : null
        if (match && (best === null || match.score > best)) {
            best = match.score
        }
    }
    return best === null ? null : { score: best * SECONDARY_FIELD_FACTOR, positions: [] }
}

/** Every space-separated term has to match; the score is their sum */
export function scoreCommandPaletteItem (item: CommandPaletteItem, text: string): { score: number, positions: number[] }|null {
    let score = 0
    const positions = new Set<number>()
    for (const term of text.split(/\s+/).filter(x => x)) {
        const match = matchTerm(item, term)
        if (!match) {
            return null
        }
        score += match.score
        match.positions.forEach(x => positions.add(x))
    }
    return { score, positions: [...positions].sort((a, b) => a - b) }
}

/**
 * Lays the items out for a query: without search text, a section of recently used items and then
 * one per kind, in the order given; with it, a single list ranked by match quality, quick
 * connect offers last (first when a provider prefix asked for one), and at most `limit` matches.
 */
export function buildCommandPaletteSections (
    items: readonly CommandPaletteItem[],
    query: CommandPaletteQuery,
    recentIds: readonly string[] = [],
    limit = Infinity,
): CommandPaletteSection[] {
    const kinds = MODE_KINDS[query.mode]
    const candidates = items.filter(x => kinds.includes(x.kind) && (!query.providerId || x.providerId === query.providerId))
    const recentRank = new Map(recentIds.map((id, index) => [id, index]))

    if (!query.text) {
        const sections: CommandPaletteSection[] = []
        const recent = candidates
            .filter(x => recentRank.has(x.id) && x.kind !== 'quick-connect')
            .sort((a, b) => recentRank.get(a.id)! - recentRank.get(b.id)!)
        if (recent.length) {
            sections.push({ id: 'recent', entries: recent.map(item => ({ item, label: item.label, positions: [] })) })
        }
        for (const kind of KIND_ORDER) {
            if (kind === 'quick-connect') {
                continue
            }
            const entries = candidates
                .filter(x => x.kind === kind && !recentRank.has(x.id))
                .map(item => ({ item, label: item.label, positions: [] }))
            if (entries.length) {
                sections.push({ id: kind, entries })
            }
        }
        return sections
    }

    const ranked: (CommandPaletteEntry & { score: number, order: number })[] = []
    candidates.forEach((item, order) => {
        if (item.kind === 'quick-connect') {
            return
        }
        const match = scoreCommandPaletteItem(item, query.text)
        if (match) {
            const rank = recentRank.get(item.id)
            const bonus = rank === undefined ? 0 : RECENT_BONUS * (1 - rank / Math.max(recentIds.length, 1))
            ranked.push({ item, label: item.label, positions: match.positions, score: match.score + bonus, order })
        }
    })
    ranked.sort((a, b) => b.score - a.score || a.order - b.order)
    const entries: CommandPaletteEntry[] = ranked.slice(0, limit).map(({ item, label, positions }) => ({ item, label, positions }))
    // Unasked for, only text that could be an address gets one
    const offers = candidates
        .filter(x => x.kind === 'quick-connect' && (query.mode !== 'all' || !/\s/.test(query.text)))
        .map(item => ({ item, label: displayLabel(item, query.text), positions: [] }))
    const more = Math.max(0, ranked.length - limit)
    return [{ id: 'results', entries: query.providerId ? [...offers, ...entries] : [...entries, ...offers], ...more ? { more } : {} }]
}

/** The sections' entries in display order, which is the keyboard's order too */
export function flattenCommandPaletteSections (sections: readonly CommandPaletteSection[]): CommandPaletteEntry[] {
    return sections.flatMap(x => x.entries)
}

const PAGE_SIZE = 10

/**
 * Where a navigation key moves the highlight in a list of `count` entries: arrows wrap around,
 * paging stops at the ends. Null for keys that don't navigate.
 */
export function navigateCommandPalette (key: string, index: number, count: number): number|null {
    if (!count) {
        return null
    }
    switch (key) {
        case 'ArrowDown':
            return (index + 1) % count
        case 'ArrowUp':
            return (index - 1 + count) % count
        case 'PageDown':
            return Math.min(count - 1, index + PAGE_SIZE)
        case 'PageUp':
            return Math.max(0, index - PAGE_SIZE)
        case 'Home':
            return 0
        case 'End':
            return count - 1
        default:
            return null
    }
}
