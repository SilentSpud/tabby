import { FONT_AWESOME_ICONS } from 'tabby-core'

/** Every Font Awesome class pair (`fas fa-x`) offered by the icon pickers */
export const ICON_CLASSES: string[] = Object.keys(FONT_AWESOME_ICONS).sort().flatMap(
    icon => FONT_AWESOME_ICONS[icon].map(style => `fa${style[0]} fa-${icon}`),
)

export function searchIcons (term: string, limit?: number): string[] {
    const query = term.trim().toLowerCase()
    const found = query ? ICON_CLASSES.filter(v => v.toLowerCase().includes(query)) : ICON_CLASSES
    return limit ? found.slice(0, limit) : found
}
