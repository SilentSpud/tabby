import { describe, expect, it } from 'vitest'
import { FONT_AWESOME_ICONS } from 'tabby-core'
import { ICON_CLASSES, searchIcons } from './icons'

describe('icon picker data', () => {
    it('expands every Font Awesome icon into its style classes', () => {
        expect(FONT_AWESOME_ICONS.folder).toEqual(['s', 'r'])
        expect(ICON_CLASSES).toContain('fas fa-folder')
        expect(ICON_CLASSES).toContain('far fa-folder')
        expect(ICON_CLASSES).toContain('fab fa-github')
        const total = Object.values(FONT_AWESOME_ICONS).reduce((n, styles) => n + styles.length, 0)
        expect(ICON_CLASSES).toHaveLength(total)
    })

    it('searches case-insensitively with an optional limit', () => {
        expect(searchIcons('GITHUB')).toContain('fab fa-github')
        expect(searchIcons('a', 3)).toHaveLength(3)
        expect(searchIcons('  ')).toHaveLength(ICON_CLASSES.length)
    })
})
