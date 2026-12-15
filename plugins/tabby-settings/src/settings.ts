import { Injectable, TranslateService, type ViewComponent } from 'tabby-core'
import { SettingsTabProvider } from './api'
import { HotkeySettingsTab } from './components/hotkeySettingsTab.component'
import { WindowSettingsTab } from './components/windowSettingsTab.component'
import { TabsSettingsTab } from './components/tabsSettingsTab.component'
import { VaultSettingsTab } from './components/vaultSettingsTab.component'
import { ConfigSyncSettingsTab } from './components/configSyncSettingsTab.component'
import { ProfilesSettingsTab } from './components/profilesSettingsTab.component'

/** @hidden */
@Injectable()
export class HotkeySettingsTabProvider extends SettingsTabProvider {
    id = 'hotkeys'
    icon = 'nf-fa-keyboard'
    title = this.translate.instant('Hotkeys')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent<any> {
        return HotkeySettingsTab
    }
}


/** @hidden */
@Injectable()
export class WindowSettingsTabProvider extends SettingsTabProvider {
    id = 'window'
    icon = 'nf-fa-window_maximize'
    title = this.translate.instant('Window')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent<any> {
        return WindowSettingsTab
    }
}


/** @hidden */
@Injectable()
export class TabsSettingsTabProvider extends SettingsTabProvider {
    id = 'tabs'
    icon = 'nf-md-tab'
    title = this.translate.instant('Tabs')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent<any> {
        return TabsSettingsTab
    }
}


/** @hidden */
@Injectable()
export class VaultSettingsTabProvider extends SettingsTabProvider {
    id = 'vault'
    icon = 'nf-fa-key'
    title = 'Vault'

    getComponentType (): ViewComponent<any> {
        return VaultSettingsTab
    }
}


/** @hidden */
@Injectable()
export class ProfilesSettingsTabProvider extends SettingsTabProvider {
    id = 'profiles'
    icon = 'nf-fa-window_restore'
    title = this.translate.instant('Profiles & connections')
    prioritized = true

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent<any> {
        return ProfilesSettingsTab
    }
}

/** @hidden */
@Injectable()
export class ConfigSyncSettingsTabProvider extends SettingsTabProvider {
    id = 'config-sync'
    icon = 'nf-fa-cloud'
    title = this.translate.instant('Config sync')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent<any> {
        return ConfigSyncSettingsTab
    }
}
