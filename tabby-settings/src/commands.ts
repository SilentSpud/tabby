import { Injectable, CommandProvider, AppService, HostAppService, TranslateService, Command, CommandLocation } from 'tabby-core'

import { SettingsTabComponent } from './components/settingsTab.component'
import cogIcon from './icons/cog.svg?raw'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SettingsCommandProvider extends CommandProvider {
    constructor (
        hostApp: HostAppService,
        private app: AppService,
        private translate: TranslateService,
    ) {
        super()
        hostApp.settingsUIRequest$.subscribe(() => this.open())
    }

    async provide (): Promise<Command[]> {
        return [{
            id: 'settings:open',
            icon: cogIcon,
            label: this.translate.instant('Settings'),
            weight: 99,
            locations: [CommandLocation.RightToolbar, CommandLocation.StartPage],
            hotkey: 'settings',
            run: async () => this.open(),
        }]
    }

    /** Focuses the settings tab, opening one if needed, optionally on a given page */
    open (activeTab?: string): void {
        const settingsTab = this.app.tabs.find(tab => tab instanceof SettingsTabComponent) as SettingsTabComponent|undefined
        if (settingsTab) {
            if (activeTab) {
                settingsTab.activeTab = activeTab
            }
            this.app.selectTab(settingsTab)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: activeTab ? { activeTab } : {} })
        }
    }
}
