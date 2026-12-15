import legacyIcons from './nerdFont/legacyIcons.json'
import './nerdFont/nerdFont.css'

export { NERD_FONT_FAMILY, NERD_FONT_MONO_FAMILY } from './nerdFont/families'

const LEGACY: Readonly<Record<string, string>> = legacyIcons
const FA_STYLES = new Set(['fa', 'fas', 'far', 'fab', 'fal', 'fa-solid', 'fa-regular', 'fa-brands', 'fa-light'])
const MODIFIERS = new Set(['fw', 'spin', 'xs', 'sm', 'lg', '2x', '3x'])

/** The Nerd Font glyph (`fa-trash_can`) closest to a Font Awesome 6 icon name (`trash-alt`) */
export function nerdFontNameForFontAwesome (name: string, regular = false): string {
    return (regular ? LEGACY[`r:${name}`] : undefined) ?? LEGACY[name] ?? `fa-${name.replace(/-/g, '_')}`
}

/**
 * The CSS classes for an icon value. Nerd Font classes (`nf nf-md-server`) pass through; Font Awesome ones
 * (`fas fa-server`) still saved in profiles, groups and third-party plugins are mapped onto Nerd Font glyphs.
 * Classes that aren't icons (`me-2`) are kept.
 */
export function iconClass (value: string|null|undefined): string {
    const tokens = (value ?? '').split(/\s+/).filter(Boolean)
    if (!tokens.length) {
        return ''
    }
    const regular = tokens.includes('far') || tokens.includes('fa-regular')
    const out = new Set<string>()
    for (const token of tokens) {
        if (FA_STYLES.has(token)) {
            out.add('nf')
        } else if (token.startsWith('nf-')) {
            out.add('nf')
            out.add(token)
        } else if (token.startsWith('fa-')) {
            const name = token.slice(3)
            out.add('nf')
            out.add(MODIFIERS.has(name) ? `nf-${name}` : `nf-${nerdFontNameForFontAwesome(name, regular)}`)
        } else {
            out.add(token)
        }
    }
    return [...out].join(' ')
}

/**
 * A Font Awesome icon value (`fas fa-server`) as its Nerd Font classes (`nf nf-fa-server`), when every
 * glyph it maps to is in `glyphs` (names without `nf-`); any other value is returned as is.
 */
export function fontAwesomeToNerdFont (value: string, glyphs: ReadonlySet<string>): string {
    const tokens = value.trim().split(/\s+/)
    if (value.trimStart().startsWith('<') || !tokens.some(t => t.startsWith('fa-') || FA_STYLES.has(t))) {
        return value
    }
    const converted = iconClass(value)
    const found = converted.split(' ')
        .filter(t => t.startsWith('nf-') && !MODIFIERS.has(t.slice(3)))
        .every(t => glyphs.has(t.slice(3)))
    return found ? converted : value
}

/** One glyph of the bundled font: `name` without the `nf-` prefix (`md-server`), `code` its hex codepoint */
export interface NerdFontGlyph {
    name: string
    code: string
}

/** The icon sets inside the font, by name prefix, in the order pickers list them */
export const NERD_FONT_SETS: readonly { prefix: string, name: string }[] = [
    { prefix: 'fa', name: 'Font Awesome' },
    { prefix: 'md', name: 'Material Design' },
    { prefix: 'cod', name: 'Codicons' },
    { prefix: 'oct', name: 'Octicons' },
    { prefix: 'dev', name: 'Devicons' },
    { prefix: 'linux', name: 'Font Logos' },
    { prefix: 'seti', name: 'Seti UI' },
    { prefix: 'fae', name: 'Font Awesome Extension' },
    { prefix: 'weather', name: 'Weather' },
    { prefix: 'custom', name: 'Custom' },
    { prefix: 'pl', name: 'Powerline' },
    { prefix: 'ple', name: 'Powerline Extra' },
    { prefix: 'pom', name: 'Pomicons' },
    { prefix: 'iec', name: 'IEC Power' },
]

let glyphsPromise: Promise<NerdFontGlyph[]>|null = null

/** Every glyph of the font, sorted by name. ~300 KB of JSON, so a separate chunk loaded on first use */
export function loadNerdFontGlyphs (): Promise<NerdFontGlyph[]> {
    glyphsPromise ??= import('./nerdFont/glyphs.json').then(mod => {
        const data: Record<string, string> = (mod as any).default ?? mod
        return Object.entries(data).map(([name, code]) => ({ name, code }))
    })
    return glyphsPromise
}
