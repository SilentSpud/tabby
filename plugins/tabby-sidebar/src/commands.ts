import { Command, CommandProvider, ConfigService, Injectable } from 'tabby-core'
import { COLLAPSE_SIDEBAR_HOTKEY, TOGGLE_SIDEBAR_HOTKEY } from './hotkeys'
import { SidebarPlusI18nService } from './i18n'
import { SidebarPlusVisibilityService } from './visibility.service'

/** The command palette's way back to a hidden sidebar, for when its hotkey is unset or forgotten */
@Injectable()
export class SidebarPlusCommandProvider extends CommandProvider {
    constructor (
        private visibility: SidebarPlusVisibilityService,
        private config: ConfigService,
        private i18n: SidebarPlusI18nService,
    ) { super() }

    async provide (): Promise<Command[]> {
        if (this.config.store.sidebarPlus?.enabled === false) {
            return []
        }
        const mode = this.visibility.mode
        const category = this.i18n.t('Sidebar')
        return [{
            id: 'sidebar-plus:toggle',
            label: this.i18n.t(mode === 'hidden' ? 'Show the sidebar' : 'Hide the sidebar'),
            hotkey: TOGGLE_SIDEBAR_HOTKEY,
            locations: [],
            category,
            run: async () => this.visibility.setMode(mode === 'hidden' ? 'shown' : 'hidden'),
        }, {
            id: 'sidebar-plus:collapse',
            label: this.i18n.t(mode === 'collapsed' ? 'Expand the sidebar' : 'Collapse the sidebar'),
            hotkey: COLLAPSE_SIDEBAR_HOTKEY,
            locations: [],
            category,
            run: async () => this.visibility.setMode(mode === 'collapsed' ? 'shown' : 'collapsed'),
        }]
    }
}
