/**
 * tabby-settings: the settings tab, its pages and the profile editor, as a
 * `definePlugin()` module (was the Angular `SettingsModule`).
 */
import corePlugin, {
    definePlugin, AppService, ConfigService, HotkeyProvider, ConfigProvider, HotkeysService, CommandProvider, SETTINGS_TAB,
} from 'tabby-core'
import { lastValueFrom } from 'rxjs'

import { SettingsTabComponent } from './components/settingsTab.component'
import { ReleaseNotesComponent } from './components/releaseNotesTab.component'
import { ConfigSyncService } from './services/configSync.service'
import { importElectronConfig } from './components/electronImportModal.component'

import { SettingsTabProvider } from './api'
import { SettingsCommandProvider } from './commands'
import { SettingsHotkeyProvider } from './hotkeys'
import { SettingsConfigProvider } from './config'
import { HotkeySettingsTabProvider, WindowSettingsTabProvider, TabsSettingsTabProvider, VaultSettingsTabProvider, ProfilesSettingsTabProvider, ConfigSyncSettingsTabProvider } from './settings'

/** The settings plugin: the settings tab and its built-in pages, the profile editor and config sync */
export default definePlugin({
    id: 'tabby-settings',
    imports: [corePlugin],
    providers: [
        { provide: CommandProvider, useExisting: SettingsCommandProvider, multi: true },
        { provide: ConfigProvider, useClass: SettingsConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: SettingsHotkeyProvider, multi: true },
        { provide: SettingsTabProvider, useClass: HotkeySettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: WindowSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: TabsSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: VaultSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: ProfilesSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: ConfigSyncSettingsTabProvider, multi: true },
        { provide: SETTINGS_TAB, useValue: SettingsTabComponent },
    ],
    /** Starts config sync, offers the Electron config import once and binds the `settings-tab.*` hotkeys */
    bootstrap (injector) {
        // Was the SettingsModule constructor
        injector.get(ConfigSyncService)
        // Once the window is up, offer upstream Tabby's settings a single time
        lastValueFrom(injector.get(AppService).ready$).then(async () => {
            await lastValueFrom(injector.get(ConfigService).ready$)
            if (!injector.get(ConfigService).store.electronImportOffered) {
                await importElectronConfig(injector, true)
            }
        }).catch(error => console.warn('The Electron config import failed:', error))
        const commands = injector.get(SettingsCommandProvider)
        injector.get(HotkeysService).hotkey$.subscribe(hotkey => {
            if (hotkey.startsWith('settings-tab.')) {
                commands.open(hotkey.substring(hotkey.indexOf('.') + 1))
            }
        })
    },
})

export * from './api'
export { SettingsTabComponent, ReleaseNotesComponent, SettingsCommandProvider, ConfigSyncService }
export { SettingsTabView, SettingsTabBody } from './components/settingsTab.view'
export { EditProfileModal, EditProfileModal as EditProfileModalComponent } from './components/editProfileModal.component'
export type { EditProfileModalProps, DefaultsMode } from './components/editProfileModal.component'
export { EditProfileGroupModal, EditProfileGroupModal as EditProfileGroupModalComponent } from './components/editProfileGroupModal.component'
export type { EditProfileGroupModalProps, EditProfileGroupModalComponentResult } from './components/editProfileGroupModal.component'
export { showProfileEditModal } from './components/profilesSettingsTab.component'
export { MultiHotkeyInput } from './components/multiHotkeyInput.component'
export { HotkeyInputModal } from './components/hotkeyInputModal.component'
export { SetVaultPassphraseModal } from './components/setVaultPassphraseModal.component'
export { importElectronConfig } from './components/electronImportModal.component'
