import { describe, expect, it } from 'vitest'
import { fontAwesomeToNerdFont, iconClass, loadNerdFontGlyphs, NERD_FONT_MONO_FAMILY } from './icons'
import { getCSSFontFamily } from './utils'

describe('iconClass', () => {
    it('passes Nerd Font classes through', () => {
        expect(iconClass('nf nf-md-server')).toBe('nf nf-md-server')
        expect(iconClass('nf-md-server')).toBe('nf nf-md-server')
    })

    it('maps saved Font Awesome classes onto Nerd Font glyphs', () => {
        expect(iconClass('fas fa-terminal')).toBe('nf nf-fa-terminal')
        expect(iconClass('fas fa-folder-open')).toBe('nf nf-fa-folder_open')
        expect(iconClass('fa-solid fa-trash-alt')).toBe('nf nf-fa-trash_can')
        expect(iconClass('fab fa-github')).toBe('nf nf-fa-github')
    })

    it('uses the outline glyph for the regular style', () => {
        expect(iconClass('far fa-star')).toBe('nf nf-fa-star_o')
        expect(iconClass('fas fa-star')).toBe('nf nf-fa-star')
    })

    it('keeps modifiers and other classes', () => {
        expect(iconClass('fas fa-fw fa-spin fa-circle-notch me-2')).toBe('nf nf-fw nf-spin nf-fa-circle_notch me-2')
    })

    it('is empty for no icon', () => {
        expect(iconClass(undefined)).toBe('')
        expect(iconClass('  ')).toBe('')
    })

    it('only names glyphs the font has', async () => {
        const glyphs = new Set((await loadNerdFontGlyphs()).map(g => g.name))
        for (const value of ['fas fa-desktop', 'fas fa-microchip', 'fas fa-history', 'fas fa-sync', 'far fa-folder', 'fas fa-network-wired']) {
            const name = iconClass(value).split(' ').find(c => c.startsWith('nf-'))!.slice(3)
            expect(glyphs.has(name), value).toBe(true)
        }
    })
})

describe('getCSSFontFamily', () => {
    it('falls back to the bundled Nerd Font after the configured fonts', () => {
        const families = getCSSFontFamily({ terminal: { font: 'Fira Code', fallbackFont: 'Noto Sans Mono' } })
        expect(families).toBe(`"Fira Code", "Noto Sans Mono", "${NERD_FONT_MONO_FAMILY}", "monospace-fallback", "monospace"`)
    })

    it('leaves the bundled Nerd Font out when switched off', () => {
        const families = getCSSFontFamily({ terminal: { font: 'Fira Code', fallbackFont: null, nerdFontSymbols: false } })
        expect(families).toBe('"Fira Code", "monospace-fallback", "monospace"')
    })
})

describe('fontAwesomeToNerdFont', () => {
    it('rewrites Font Awesome icons the font has and keeps the rest', async () => {
        const glyphs = new Set((await loadNerdFontGlyphs()).map(g => g.name))
        expect(fontAwesomeToNerdFont('fas fa-server', glyphs)).toBe('nf nf-fa-server')
        expect(fontAwesomeToNerdFont('fas fa-no-such-icon-anywhere', glyphs)).toBe('fas fa-no-such-icon-anywhere')
        expect(fontAwesomeToNerdFont('nf nf-md-server', glyphs)).toBe('nf nf-md-server')
        expect(fontAwesomeToNerdFont('<svg class="fa-x"></svg>', glyphs)).toBe('<svg class="fa-x"></svg>')
    })
})
