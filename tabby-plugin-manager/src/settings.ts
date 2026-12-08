import { Injectable, type ViewComponent } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { PluginsSettingsTab } from './components/pluginsSettingsTab.component'

/** @hidden */
@Injectable()
export class PluginsSettingsTabProvider extends SettingsTabProvider {
    id = 'plugins'
    title = 'Plugins'

    getComponentType (): ViewComponent<any> {
        return PluginsSettingsTab
    }
}
