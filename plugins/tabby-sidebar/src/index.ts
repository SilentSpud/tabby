import corePlugin, { APP_ROOT_SLOT, CommandProvider, ConfigProvider, definePlugin, HotkeyProvider } from 'tabby-core'
import { SidebarPlusCommandProvider } from './commands'

import { SidebarPlusConfigProvider } from './configProvider'
import { SidebarPlusSettingsTabProvider } from './settings'
import { SIDEBAR_SLOT, SidebarPlusMountService } from './mount.service'
import { SidebarPlusHotkeyProvider, SidebarPlusHotkeyService } from './hotkeys'
import { SidebarPlusI18nService } from './i18n'
import { SettingsTabProvider } from './host'

/**
 * The built-in sidebar (was `SidebarPlusModule`). Its tab classes and
 * sessions come from tabby-ssh, tabby-terminal and tabby-settings through
 * `./host`; list those plugins before this one in the built-ins.
 */
export default definePlugin({
    id: 'tabby-sidebar',
    imports: [corePlugin],
    providers: [
        { provide: ConfigProvider, useClass: SidebarPlusConfigProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SidebarPlusSettingsTabProvider, multi: true },
        { provide: HotkeyProvider, useClass: SidebarPlusHotkeyProvider, multi: true },
        { provide: CommandProvider, useClass: SidebarPlusCommandProvider, multi: true },
        { provide: APP_ROOT_SLOT, useValue: SIDEBAR_SLOT, multi: true },
    ],
    bootstrap (injector) {
        // Instantiated for their constructors' work: translations, the hotkey
        // stream, and deciding what the app root slot shows once the app is ready.
        injector.get(SidebarPlusI18nService).install()
        injector.get(SidebarPlusHotkeyService)
        injector.get(SidebarPlusMountService)
    },
})

export { SidebarTreeView } from './components/sidebarTree.view'
export { SidebarPlusTreeComponent } from './components/sidebarTree.component'
