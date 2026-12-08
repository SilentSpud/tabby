import corePlugin, { APP_ROOT_SLOT, ConfigProvider, definePlugin, HotkeyProvider } from 'tabby-core'

import { SidebarPlusSettingsTab } from './components/settingsTab.component'
import { SidebarPlusConfigProvider } from './configProvider'
import { SidebarPlusSettingsTabProvider } from './settings'
import { SFTP_DOCK_SLOT, SIDEBAR_SLOT, SidebarPlusMountService } from './mount.service'
import { SidebarPlusHotkeyProvider, SidebarPlusHotkeyService } from './hotkeys'
import { SidebarPlusTempFilesService } from './tempFiles.service'
import { SidebarPlusI18nService } from './i18n'
import { BetterPanelContribution, SIDEBAR_PANEL_TOKEN } from './betterPanel'
import { SettingsTabProvider } from './host'

/**
 * This plugin's entry in the shared "Better Tabby" settings tab (see
 * betterPanel.ts). Defined here and not in betterPanel.ts, which must stay
 * free of component imports.
 */
const SIDEBAR_PANEL_CONTRIBUTION: BetterPanelContribution = {
    id: 'sidebar',
    title: 'Better Sidebar',
    hostWeight: 10,
    componentType: SidebarPlusSettingsTab,
}

/**
 * The built-in sidebar (was `SidebarPlusModule`). Its tab classes and
 * sessions come from tabby-ssh, tabby-terminal and tabby-settings through
 * `./host`; list those plugins before this one in the built-ins.
 */
export default definePlugin({
    id: 'tabby-better-sidebar',
    imports: [corePlugin],
    providers: [
        { provide: ConfigProvider, useClass: SidebarPlusConfigProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SidebarPlusSettingsTabProvider, multi: true },
        { provide: HotkeyProvider, useClass: SidebarPlusHotkeyProvider, multi: true },
        { provide: SIDEBAR_PANEL_TOKEN, useValue: SIDEBAR_PANEL_CONTRIBUTION },
        { provide: APP_ROOT_SLOT, useValue: SIDEBAR_SLOT, multi: true },
        { provide: APP_ROOT_SLOT, useValue: SFTP_DOCK_SLOT, multi: true },
    ],
    bootstrap (injector) {
        // Instantiated for their constructors' work: translations, the hotkey
        // stream, purging what earlier runs left in the temp directory, and
        // deciding what the app root slots show once the app is ready.
        injector.get(SidebarPlusI18nService).install()
        injector.get(SidebarPlusHotkeyService)
        injector.get(SidebarPlusTempFilesService)
        injector.get(SidebarPlusMountService)
    },
})

export { SidebarTreeView } from './components/sidebarTree.view'
export { SidebarPlusTreeComponent } from './components/sidebarTree.component'
