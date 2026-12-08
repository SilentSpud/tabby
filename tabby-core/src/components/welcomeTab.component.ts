import { Injectable, Injector } from '../di'
import { TranslateService } from '../ui/i18n'
import { Version } from '../reactive'
import { BaseTabComponent } from './baseTab.component'
import { ConfigService } from '../services/config.service'
import { LocaleService } from '../services/locale.service'
import { WelcomeTabView } from './welcomeTab.view'

/**
 * The first-run tab. Example of the tab contract: logic and state here, the
 * view in `welcomeTab.view.tsx`, linked by `static view`.
 * @hidden
 */
@Injectable()
export class WelcomeTabComponent extends BaseTabComponent {
    static view = WelcomeTabView
    static hostTag = 'welcome-page'

    allLanguages = LocaleService.allLanguages

    /** Plain field made reactive with a version signal (a `createSignal` would do as well) */
    get enableGlobalHotkey (): boolean { this.changed.track(); return this._enableGlobalHotkey }
    set enableGlobalHotkey (value: boolean) { this._enableGlobalHotkey = value; this.changed.bump() }
    private _enableGlobalHotkey = true
    private changed = new Version('welcome')

    constructor (
        public config: ConfigService,
        public locale: LocaleService,
        translate: TranslateService,
        injector: Injector,
    ) {
        super(injector)
        this.setTitle(translate.instant('Welcome'))
    }

    async closeAndDisable (): Promise<void> {
        this.config.store.enableWelcomeTab = false
        this.config.store.pluginBlacklist = []
        if (!this.enableGlobalHotkey) {
            this.config.store.hotkeys['toggle-window'] = []
        }
        await this.config.save()
        this.destroy()
    }
}
