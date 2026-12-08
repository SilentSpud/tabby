import { describe, expect, it } from 'vitest'
import { ALL_LANGUAGES } from 'tabby-core'
import { AVAILABLE_LOCALES, poLoader } from './locale'

describe('locale/*.po', () => {
    it('has a file for every language in the language list', () => {
        for (const lang of ALL_LANGUAGES) {
            expect(AVAILABLE_LOCALES, lang.code).toContain(lang.code)
        }
    })

    it('parses every .po file into a non-empty table', async () => {
        for (const lang of AVAILABLE_LOCALES) {
            const table = await poLoader(lang)
            expect(Object.keys(table).length, lang).toBeGreaterThan(0)
        }
        const german = await poLoader('de-DE')
        expect(german['Settings']).toBe('Einstellungen')
    })
})
