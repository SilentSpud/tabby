import { Injectable, TranslateService } from 'tabby-core'

import fr_FR from './fr-FR'
import es_ES from './es-ES'
import de_DE from './de-DE'
import zh_CN from './zh-CN'

/**
 * Plugin UI translations, grafted onto Tabby's own mechanism.
 *
 * Same design as tabby-better-vault's I18nService — the contract is
 * DUPLICATED between the Better plugins, like betterPanel.ts, never shared
 * through an npm import. The hard-won rules it encodes (all measured on the
 * vault, see its src/i18n/index.ts for the full rationale):
 *
 * - Tabby already mounts `TranslateService` (ngx-translate) and re-exports it
 *   from `tabby-core` — verified in the compiled bundle there. The
 *   `| translate` pipe reaches our templates through TabbyCoreModule, which
 *   src/index.ts already imports. No dependency to add.
 * - `@ngx-translate/core` is NOT a dependency of this project and must never
 *   become one: it is bundled INSIDE tabby-core and does not exist as a
 *   resolvable module at runtime — an external import would be a dead
 *   `require` (the vault's #V8 family, inverted).
 * - THE ENGLISH SOURCE STRING IS THE KEY. Tabby's missing-translation
 *   handler compiles the key itself when no translation exists, so every UI
 *   string in this plugin's code is written in English and the tables below
 *   translate it. A user in an uncovered locale sees English, never French.
 */

/**
 * Covered languages, by Tabby locale code — the vault's three, plus zh-CN.
 *
 * Locale codes, not language codes: Tabby tells `en-US` from `en-GB`; an
 * entry under `fr` would never be found. `en-US` is deliberately absent —
 * our source strings ARE the English; registering an identity table would
 * make the locale exist in `translate.langs`, which is exactly what the
 * `merge()` comment below explains must not happen.
 */
const TABLES: Record<string, Record<string, string>> = {
    'fr-FR': fr_FR,
    'es-ES': es_ES,
    'de-DE': de_DE,
    'zh-CN': zh_CN,
}

@Injectable({ providedIn: 'root' })
export class SidebarPlusI18nService {
    constructor (
        private translate: TranslateService,
    ) { }

    /**
     * Hooks the tables onto Tabby's language lifecycle. Called from the
     * plugin's bootstrap: subscription only, nothing that can block the
     * startup path.
     *
     * `lang$` replays the current language and emits after `use()` has
     * loaded the language's own `.po` table, so merging here never runs
     * ahead of Tabby's translations (see merge()).
     */
    install (): void {
        this.translate.lang$.subscribe(lang => this.merge(lang))
    }

    /**
     * Adds our strings to Tabby's for this locale.
     *
     * The third argument is NOT optional despite its default: without `true`,
     * `setTranslation()` REPLACES the language's table and the whole app
     * falls back to English. And never call this for a locale Tabby has not
     * loaded yet: `setTranslation()` registers the locale in
     * `translate.langs`, and `TranslateService.use()` only loads a .po for a
     * language that has no table yet — registering first would skip
     * Tabby's own translations for the session.
     */
    private merge (lang: string): void {
        const table = TABLES[lang]
        if (!table) {
            return
        }
        try {
            this.translate.setTranslation(lang, table, true)
        } catch (e) {
            // A table that fails to load leaves English in place: degraded
            // but usable. Nothing here justifies breaking Tabby.
            console.warn(`[tabby-better-sidebar] could not register ${lang} translations`, e)
        }
    }

    /**
     * Translates a source string, with ICU `{name}` params. Reactive: read
     * from a view, it re-renders when the language changes.
     */
    t (source: string, params?: Record<string, any>): string {
        return this.translate.t(source, params)
    }
}
