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
})
