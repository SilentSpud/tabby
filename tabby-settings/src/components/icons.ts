import iconsData from '../../../tabby-core/src/icons.json'

/** Every Font Awesome class pair (`fas fa-x`) offered by the icon pickers */
export const ICON_CLASSES: string[] = Object.keys(iconsData).sort().flatMap(
    icon => (iconsData as Record<string, string[]>)[icon].map(style => `fa${style[0]} fa-${icon}`),
)

export function searchIcons (term: string, limit?: number): string[] {
    const query = term.trim().toLowerCase()
    const found = query ? ICON_CLASSES.filter(v => v.toLowerCase().includes(query)) : ICON_CLASSES
    return limit ? found.slice(0, limit) : found
}
