import { ALL_LANGUAGES, type TranslationLoader, type TranslationTable } from 'tabby-core'

/** `locale/*.json`, each bundled as its own lazily loaded chunk */
const CATALOGUES = import.meta.glob<TranslationTable>('../../../locale/*.json', { import: 'default' })

export const AVAILABLE_LOCALES = Object.keys(CATALOGUES).map(path => path.replace(/^.*\/([^/]+)\.json$/, '$1'))

/**
 * Loads `locale/<lang>.json` (English source text -> ICU message) into a
 * TranslateService table. Untranslated strings are absent from the file, so
 * they fall back to the en-US catalogue and then to the key itself.
 */
export const jsonLoader: TranslationLoader = async lang => {
    const load = Object.entries(CATALOGUES).find(([path]) => path.endsWith(`/${lang}.json`))?.[1]
    if (!load) {
        return {}
    }
    return { ...await load() }
}

/**
 * Same choice as `LocaleService.refresh()`: the configured language, else
 * the first system language Tabby has, else en-US.
 */
export function pickLanguage (configured: string | null | undefined, systemLanguages: readonly string[] = globalThis.navigator?.languages ?? []): string {
    if (configured) {
        return configured
    }
    return systemLanguages.find(l => ALL_LANGUAGES.some(x => x.code === l)) ?? 'en-US'
}
