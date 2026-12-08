import { ALL_LANGUAGES, parsePo, type TranslationLoader } from 'tabby-core'

/** `locale/*.po`, each bundled as its own lazily loaded chunk */
const PO_FILES = import.meta.glob<string>('../../../locale/*.po', { query: '?raw', import: 'default' })

export const AVAILABLE_LOCALES = Object.keys(PO_FILES).map(path => path.replace(/^.*\/([^/]+)\.po$/, '$1'))

/** Loads `locale/<lang>.po` into a TranslateService table */
export const poLoader: TranslationLoader = async lang => {
    const load = Object.entries(PO_FILES).find(([path]) => path.endsWith(`/${lang}.po`))?.[1]
    if (!load) {
        return {}
    }
    return parsePo(await load())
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
