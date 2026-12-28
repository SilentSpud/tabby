import { Accessor, createSignal } from 'solid-js'
import { translator } from '@solid-primitives/i18n'
import { IntlMessageFormat } from 'intl-messageformat'
import { BehaviorSubject, Observable, Subject } from 'rxjs'
import { distinctUntilChanged, map } from 'rxjs/operators'
import { Injectable, inject } from '../di'

/** Translations of one language, keyed by the English source string */
export type TranslationTable = Record<string, string>
/** Fetches the table of a language */
export type TranslationLoader = (lang: string) => Promise<TranslationTable>
/** Values for the placeholders of a message */
export type TranslateParams = Record<string, unknown>

/** Payload of `TranslateService.onLangChange` */
export interface LangChangeEvent {
    lang: string
    translations: TranslationTable
}

/** Languages Tabby ships, same list as `LocaleService.allLanguages` */
export const ALL_LANGUAGES: readonly { code: string, name: string }[] = [
    { code: 'af-ZA', name: 'Afrikaans' },
    { code: 'id-ID', name: 'Bahasa Indonesia' },
    { code: 'cs-CZ', name: 'Čeština' },
    { code: 'da-DK', name: 'Dansk' },
    { code: 'de-DE', name: 'Deutsch' },
    { code: 'en-GB', name: 'English (UK)' },
    { code: 'en-US', name: 'English (US)' },
    { code: 'es-ES', name: 'Español' },
    { code: 'fr-FR', name: 'Français' },
    { code: 'hr-HR', name: 'Hrvatski' },
    { code: 'it-IT', name: 'Italiano' },
    { code: 'pl-PL', name: 'Polski' },
    { code: 'pt-PT', name: 'Português' },
    { code: 'pt-BR', name: 'Português do Brasil' },
    { code: 'sv-SE', name: 'Svenska' },
    { code: 'tr-TR', name: 'Türkçe' },
    { code: 'bg-BG', name: 'Български' },
    { code: 'ru-RU', name: 'Русский' },
    { code: 'sr-SP', name: 'Српски' },
    { code: 'uk-UA', name: 'Українська' },
    { code: 'ja-JP', name: '日本語' },
    { code: 'ko-KR', name: '한국어' },
    { code: 'zh-CN', name: '中文（简体）' },
    { code: 'zh-TW', name: '中文 (繁體)' },
]

/**
 * `@ngx-translate/core`'s `TranslateService` with the messageformat compiler,
 * without Angular. Keys are the English source strings (as in `locale/*.json`);
 * values are ICU MessageFormat (`{name}`, `{count, plural, one {...} other {...}}`).
 * Missing keys are formatted as messages themselves, like
 * `CustomMissingTranslationHandler` did.
 *
 * Components use `useTranslate()` (`t('Save')`), which re-renders on
 * language changes; services keep calling `translate.instant(...)`.
 */
@Injectable({ providedIn: 'root' })
export class TranslateService {
    private tables = new Map<string, TranslationTable>()
    /** Active language over the en-US table (the source texts), like LocaleService did */
    private active: TranslationTable = {}
    private formatCache = new Map<string, IntlMessageFormat | string>()
    private loader: TranslationLoader | null = null
    private lang = 'en-US'
    private langSubject = new BehaviorSubject<string>('en-US')
    private langChange = new Subject<LangChangeEvent>()
    private version: Accessor<number>
    private setVersion: (fn: (v: number) => number) => void
    private lookup: (key: string, params?: TranslateParams) => string

    readonly defaultLang = 'en-US'

    constructor () {
        const [version, setVersion] = createSignal(0, { ownedWrite: true })
        this.version = version
        this.setVersion = setVersion
        this.lookup = translator(
            () => this.active,
            (message: string, params?: TranslateParams) => this.format(message, params),
            (key: string, params?: TranslateParams) => this.format(key, params),
        ) as any
    }

    /** Code of the active language, such as `de-DE` */
    get currentLang (): string {
        return this.lang
    }

    /** Codes of the languages whose tables have been loaded or set */
    get langs (): string[] {
        return [...this.tables.keys()]
    }

    /** Emits `{ lang, translations }` after every language switch */
    get onLangChange (): Observable<LangChangeEvent> {
        return this.langChange
    }

    /** Current language, replaying the last value */
    get lang$ (): Observable<string> {
        return this.langSubject.pipe(distinctUntilChanged())
    }

    /** Where `use()` gets tables it does not have yet (the frontend loads `locale/*.json`) */
    setLoader (loader: TranslationLoader): void {
        this.loader = loader
    }

    /** Sets a language's table, replacing it unless `merge` */
    setTranslation (lang: string, table: TranslationTable, merge = false): void {
        this.tables.set(lang, merge ? { ...this.tables.get(lang), ...table } : { ...table })
        if (lang === this.lang || lang === this.defaultLang) {
            this.activate()
        }
    }

    private activate (): void {
        this.active = { ...this.tables.get(this.defaultLang), ...this.tables.get(this.lang) }
        this.formatCache.clear()
        this.setVersion(v => v + 1)
    }

    /** Switches the language, loading its table through the loader if needed */
    async use (lang: string): Promise<void> {
        for (const needed of new Set([this.defaultLang, lang])) {
            if (!this.tables.has(needed) && this.loader) {
                try {
                    this.tables.set(needed, { ...await this.loader(needed) })
                } catch (error) {
                    console.warn(`Could not load translations for ${needed}:`, error)
                    this.tables.set(needed, {})
                }
            }
        }
        this.lang = lang
        this.activate()
        this.langSubject.next(lang)
        this.langChange.next({ lang, translations: this.tables.get(lang) ?? {} })
    }

    /** Same as ngx-translate: also accepts an array of keys and returns a key -> text map */
    instant (key: string, params?: TranslateParams): string
    instant (key: string[], params?: TranslateParams): Record<string, string>
    instant (key: string | string[], params?: TranslateParams): string | Record<string, string> {
        if (Array.isArray(key)) {
            return Object.fromEntries(key.map(k => [k, this.instant(k, params)]))
        }
        if (!key) {
            return key
        }
        return this.lookup(key, params)
    }

    /** Emits once with the current translation */
    get (key: string, params?: TranslateParams): Observable<string> {
        return new BehaviorSubject(this.instant(key, params)).asObservable()
    }

    /** Emits the translation now and after every language change */
    stream (key: string, params?: TranslateParams): Observable<string> {
        return this.lang$.pipe(map(() => this.instant(key, params)))
    }

    /** Reactive translation for Solid: tracks the language */
    t = (key: string, params?: TranslateParams): string => {
        this.version()
        return this.instant(key, params)
    }

    private format (message: string, params?: TranslateParams): string {
        let compiled = this.formatCache.get(message)
        if (compiled === undefined) {
            try {
                compiled = /[{}]/.test(message) ? new IntlMessageFormat(message, this.lang, undefined, { ignoreTag: true }) : message
            } catch {
                compiled = message
            }
            this.formatCache.set(message, compiled)
        }
        if (typeof compiled === 'string') {
            return compiled
        }
        try {
            return String(compiled.format(params as any))
        } catch {
            return message
        }
    }
}

/**
 * The reactive `t()` for components (replaces the `| translate` pipe and the
 * `translate` attribute):
 *
 * ```tsx
 * const t = useTranslate()
 * return <button>{t('Save')}</button>
 * ```
 */
export function useTranslate (): (key: string, params?: TranslateParams) => string {
    return inject(TranslateService).t
}

/**
 * Marks a string for extraction without translating it (replaces
 * `marker as _` from `@biesbjerg/ngx-translate-extract-marker`).
 */
export function _ (key: string): string {
    return key
}

/** Angular `DatePipe` 'medium' / `tabbyDate` pipe replacement */
export function formatDate (date: string | number | Date, locale?: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'medium' }): string {
    const value = date instanceof Date ? date : new Date(date)
    if (isNaN(value.getTime())) {
        return ''
    }
    return new Intl.DateTimeFormat(locale, options).format(value)
}
