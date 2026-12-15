import { describe, expect, it } from 'vitest'
import { parseXresourcesScheme } from './parse'
import { loadBundledSchemes } from './schemes'

describe('community colour schemes', () => {
    it('parses colours, cursor and #define variables', () => {
        const scheme = parseXresourcesScheme('Test ', [
            '! comment',
            '#define fg #111111',
            '*.foreground:  fg',
            '*.background:  #222222',
            '*.cursorColor: #333333',
            '*.color0:      #000000',
            '*.color1:      #ff0000',
            '*.color3:      #00ff00',
        ].join('\n'))
        expect(scheme).toEqual({
            name: 'Test',
            foreground: '#111111',
            background: '#222222',
            cursor: '#333333',
            // stops at the first gap, like the webpack version
            colors: ['#000000', '#ff0000'],
        })
    })

    it('loads every bundled scheme without Node fs', () => {
        const schemes = loadBundledSchemes()
        expect(schemes.length).toBeGreaterThan(150)
        const names = schemes.map(x => x.name)
        expect(names).toContain('3024 Day')
        expect(names).toContain('Dracula')
        expect(new Set(names).size).toBe(names.length)
        for (const scheme of schemes) {
            expect(scheme.foreground, scheme.name).toMatch(/^#[0-9a-f]{6}$/i)
            expect(scheme.background, scheme.name).toMatch(/^#[0-9a-f]{6}$/i)
            expect(scheme.colors.length, scheme.name).toBeGreaterThanOrEqual(16)
        }
    })

    it('bundles the Catppuccin flavours', () => {
        const schemes = loadBundledSchemes()
        const byName = (name: string) => schemes.find(x => x.name === name)
        for (const name of ['Catppuccin Latte', 'Catppuccin Frappe', 'Catppuccin Macchiato', 'Catppuccin Mocha']) {
            expect(byName(name)?.colors, name).toHaveLength(16)
        }
        expect(byName('Catppuccin Mocha')).toMatchObject({ background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc' })
        expect(byName('Catppuccin Latte')).toMatchObject({ background: '#eff1f5', foreground: '#4c4f69', cursor: '#dc8a78' })
        expect(byName('Catppuccin Frappe')?.colors[1]).toBe('#e78284')
        expect(byName('Catppuccin Macchiato')?.colors[4]).toBe('#8aadf4')
    })
})
