import { Injectable, Inject, Optional, CommandProvider, AppService, ConfigService, HostAppService, TranslateService, Command, CommandLocation } from 'tabby-core'

import { SettingsTabComponent } from './components/settingsTab.component'
import { SettingsTabProvider } from './api'
import cogIcon from './icons/cog.svg?raw'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SettingsCommandProvider extends CommandProvider {
    constructor (
        hostApp: HostAppService,
        private app: AppService,
        private translate: TranslateService,
        private config: ConfigService,
        @Optional() @Inject(SettingsTabProvider) private settingsProviders: SettingsTabProvider[]|null,
    ) {
        super()
        hostApp.settingsUIRequest$.subscribe(() => this.open())
    }

    async provide (): Promise<Command[]> {
        const category = this.translate.instant('Settings')
        const keywords = [category, 'preferences', 'options']
        // Each page, for the command palette; the same list the settings tab shows
        const pages: [string, string, string][] = [
            ['application', 'nf nf-fa-window_maximize', this.translate.instant('Application')],
            ...this.config.enabledServices(this.settingsProviders ?? [])
                .filter(x => !!x.getComponentType())
                .map((x): [string, string, string] => [x.id, x.icon, x.title]),
            ['config-file', 'nf nf-fa-code', this.translate.instant('Config file')],
        ]
        return [{
            id: 'settings:open',
            icon: cogIcon,
            label: this.translate.instant('Settings'),
            weight: 99,
            locations: [CommandLocation.RightToolbar, CommandLocation.StartPage],
            hotkey: 'settings',
            category,
            run: async () => this.open(),
        }, ...pages.map(([page, icon, title]): Command => ({
            id: `settings:page:${page}`,
            icon,
            label: title,
            category,
            keywords,
            weight: 99,
            locations: [],
            run: async () => this.open(page),
        }))]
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
