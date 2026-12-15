import { Command, CommandProvider, ConfigService, Injectable, TranslateService } from 'tabby-core'
import { COLLAPSE_SIDEBAR_HOTKEY, TOGGLE_SIDEBAR_HOTKEY } from './hotkeys'
import { SidebarPlusVisibilityService } from './visibility.service'

/** The command palette's way back to a hidden sidebar, for when its hotkey is unset or forgotten */
@Injectable()
export class SidebarPlusCommandProvider extends CommandProvider {
    constructor (
        private visibility: SidebarPlusVisibilityService,
        private config: ConfigService,
        private translate: TranslateService,
    ) { super() }

    async provide (): Promise<Command[]> {
        if (this.config.store.sidebarPlus?.enabled === false) {
            return []
        }
        const mode = this.visibility.mode
        const category = this.translate.instant('Sidebar')
        return [{
            id: 'sidebar-plus:toggle',
            label: mode === 'hidden' ? this.translate.instant('Show the sidebar') : this.translate.instant('Hide the sidebar'),
            hotkey: TOGGLE_SIDEBAR_HOTKEY,
            locations: [],
            category,
            run: async () => this.visibility.setMode(mode === 'hidden' ? 'shown' : 'hidden'),
        }, {
            id: 'sidebar-plus:collapse',
            label: mode === 'collapsed' ? this.translate.instant('Expand the sidebar') : this.translate.instant('Collapse the sidebar'),
            hotkey: COLLAPSE_SIDEBAR_HOTKEY,
            locations: [],
            category,
            run: async () => this.visibility.setMode(mode === 'collapsed' ? 'shown' : 'collapsed'),
        }]
    }
}
