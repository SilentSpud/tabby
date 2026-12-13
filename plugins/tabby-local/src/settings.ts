import { Injectable, HostAppService, Platform, type ViewComponent } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { ShellSettingsTab } from './components/shellSettingsTab.component'

/** @hidden */
@Injectable()
export class ShellSettingsTabProvider extends SettingsTabProvider {
    id = 'terminal-shell'
    icon = 'nf-fa-list_ul'
    title = 'Shell'

    constructor (private hostApp: HostAppService) {
        super()
    }

    getComponentType (): ViewComponent|null {
        if (this.hostApp.platform === Platform.Windows) {
            return ShellSettingsTab
        }
        return null
    }
}
