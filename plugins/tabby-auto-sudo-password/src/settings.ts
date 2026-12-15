import { Injectable, TranslateService, type ViewComponent } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { SudoSettingsTab } from './components/sudoSettingsTab.component'

/** @hidden */
@Injectable()
export class SudoSettingsTabProvider extends SettingsTabProvider {
    id = 'auto-sudo-password'
    icon = 'nf-fa-user_shield'
    title = this.translate.instant('Sudo passwords')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return SudoSettingsTab
    }
}
