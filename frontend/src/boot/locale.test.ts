import { describe, expect, it } from 'vitest'
import { IntlMessageFormat } from 'intl-messageformat'
import { ALL_LANGUAGES, Injector, TranslateService } from 'tabby-core'
import { AVAILABLE_LOCALES, jsonLoader } from './locale'

describe('locale/*.json', () => {
    it('has a file for every language in the language list', () => {
        for (const lang of ALL_LANGUAGES) {
            expect(AVAILABLE_LOCALES, lang.code).toContain(lang.code)
        }
    })

    it('loads every catalogue as a non-empty table of non-empty strings', async () => {
        for (const lang of AVAILABLE_LOCALES) {
            const table = await jsonLoader(lang)
            expect(Object.keys(table).length, lang).toBeGreaterThan(0)
            for (const [key, value] of Object.entries(table)) {
                expect(typeof value === 'string' && value !== '', `${lang}: ${key}`).toBe(true)
                if (key.startsWith('id.')) {
                    expect(value.startsWith('id.'), `${lang}: ${key} is translated as a key: ${value}`).toBe(false)
                }
            }
        }
        const german = await jsonLoader('de-DE')
        expect(german['Settings']).toBe('Einstellungen')
    })

    it('has valid ICU messages with the placeholders of the English text', async () => {
        const names = (message: string) => [...new Set([...message.matchAll(/\{\s*([\w-]+)\s*[,}]/g)].map(m => m[1]))].sort()
        for (const lang of AVAILABLE_LOCALES) {
            const table = await jsonLoader(lang)
            for (const [key, value] of Object.entries(table)) {
                if (!/[{}]/.test(key) && !/[{}]/.test(value)) {
                    continue
                }
                expect(() => new IntlMessageFormat(value, lang, undefined, { ignoreTag: true }), `${lang}: ${key}`).not.toThrow()
                expect(names(value), `${lang}: ${key}`).toEqual(names(key))
            }
        }
    })

    it('en-US lists every key with its English text', async () => {
        const english = await jsonLoader('en-US')
        for (const [key, value] of Object.entries(english)) {
            if (!key.startsWith('id.')) {
                expect(value, key).toBe(key)
            } else {
                expect(value, key).not.toBe(key)
            }
        }
    })

    it('switches TranslateService to German through the real loader', async () => {
        const translate = Injector.create([]).get(TranslateService)
        translate.setLoader(jsonLoader)
        expect(translate.instant('Abort all')).toBe('Abort all')
        await translate.use('de-DE')
        expect(translate.instant('Abort all')).toBe('Alles abbrechen')
        expect(translate.instant('{name} copy', { name: 'SSH' })).toBe('SSH Kopie')
        expect(translate.instant('id.port-forwarding.dynamic')).toBe('Dynamisch')
        await translate.use('en-US')
        expect(translate.instant('Abort all')).toBe('Abort all')
        expect(translate.instant('id.port-forwarding.dynamic')).toBe('Dynamic')
    })

    it('falls back to the English text of id.* keys a language lacks', async () => {
        expect((await jsonLoader('da-DK'))['id.port-forwarding.dynamic']).toBeUndefined()
        const translate = Injector.create([]).get(TranslateService)
        translate.setLoader(jsonLoader)
        await translate.use('da-DK')
        expect(translate.instant('id.port-forwarding.dynamic')).toBe('Dynamic')
    })
})
