import { Injectable } from 'tabby-core'
import { SettingsTabProvider } from './host'

import { SidebarPlusSettingsTab } from './components/settingsTab.component'

/** Settings tab id; the sidebar opens it by this id. */
export const SIDEBAR_SETTINGS_TAB_ID = 'sidebar'

/** @hidden */
@Injectable()
export class SidebarPlusSettingsTabProvider extends SettingsTabProvider {
    id = SIDEBAR_SETTINGS_TAB_ID
    icon = 'nf-fa-list'
    title = 'Sidebar'

    getComponentType (): any {
        return SidebarPlusSettingsTab
    }
}
