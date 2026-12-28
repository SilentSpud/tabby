import { Observable, Subject } from 'rxjs'
import { distinctUntilChanged } from 'rxjs/operators'
import { Injectable } from '../di'
import { ALL_LANGUAGES, TranslateService, formatDate } from '../ui/i18n'
import { ConfigService } from './config.service'
import { LogService, Logger } from './log.service'

/**
 * Follows `config.store.language` and switches the {@link TranslateService}.
 * Translation tables come from the loader the frontend installs
 * (`translate.setLoader()`, `locale/*.json`).
 */
@Injectable({ providedIn: 'root' })
export class LocaleService {
    private logger: Logger

    static allLanguages: { code: string, name: string }[] = ALL_LANGUAGES.map(x => ({ ...x }))

    /** Emits the language code whenever the UI language changes. */
    get localeChanged$ (): Observable<string> {
        return this.localeChanged.pipe(distinctUntilChanged())
    }

    private locale = 'en-US'
    private localeChanged = new Subject<string>()

    constructor (
        private config: ConfigService,
        private translate: TranslateService,
        log: LogService,
    ) {
        this.logger = log.create('translate')
        config.changed$.subscribe(() => {
            this.refresh()
        })
        config.ready$.subscribe(() => {
            this.refresh()
        })

        const d = new Date()
        if (d.getMonth() === 3 && d.getDate() === 1) {
            LocaleService.allLanguages.find(x => x.code === 'en-US')!.name = 'English (simplified)'
            LocaleService.allLanguages.find(x => x.code === 'en-GB')!.name = 'English (traditional)'
        }
    }

    /** Re-applies the configured language, or the first supported system one when none is set. */
    refresh (): void {
        let lang = this.config.store.language
        if (!lang) {
            for (const systemLanguage of navigator.languages) {
                if (!lang && LocaleService.allLanguages.some(x => x.code === systemLanguage)) {
                    lang = systemLanguage
                }
            }
        }
        lang ??= 'en-US'
        this.setLocale(lang)
    }

    /** Switches the UI language without storing it in the config. */
    async setLocale (lang: string): Promise<void> {
        if (lang !== this.translate.currentLang || !this.translate.langs.includes(lang)) {
            await this.translate.use(lang)
        }
        this.locale = lang
        this.localeChanged.next(lang)
        this.logger.debug('Setting language to', lang)
    }

    /** The current language code, such as `en-US`. */
    getLocale (): string {
        return this.locale
    }

    /** Replaces the `tabbyDate` pipe */
    formatDate (date: string | number | Date): string {
        return formatDate(date, this.locale)
    }
}
