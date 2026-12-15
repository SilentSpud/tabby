/**
 * tabby-core: services, the tab model and the Solid UI layer, as a
 * `definePlugin()` module (was the Angular `AppModule`).
 */
import { lastValueFrom } from 'rxjs'
import { definePlugin, Injector, type Provider } from './di'
import { ROOT_COMPONENT, TranslateService } from './ui'

import {
    Theme, CLIHandler, TabRecoveryProvider, HotkeyProvider, ConfigProvider, PlatformService, FileProvider,
    ProfilesService, ProfileProvider, QuickConnectProfileProvider, Profile, SelectorOption, SelectorService,
    CommandProvider, PartialProfileGroup, ProfileGroup, HostWindowService,
} from './api'
import { SplitTabRecoveryProvider } from './components/splitTab.component'
import { WelcomeTabComponent } from './components/welcomeTab.component'
import { AppRoot } from './components/appRoot.component.tsx'

import { AppService } from './services/app.service'
import { ConfigService } from './services/config.service'
import { VaultFileProvider } from './services/vault.service'
import { HotkeysService } from './services/hotkeys.service'
import { LocaleService } from './services/locale.service'
import { CommandService } from './services/commands.service'
import { ThemesService } from './services/themes.service'
import { ProfileReconnectService } from './services/profileReconnect.service'
import { LogService } from './services/log.service'

import { NewTheme } from './theme'
import { CoreConfigProvider } from './config'
import { AppHotkeyProvider } from './hotkeys'
import { LastCLIHandler, ProfileCLIHandler } from './cli'
import { SplitLayoutProfilesService } from './profiles'
import { CoreCommandProvider, TaskCompletionCommandProvider } from './commands'

export * from './di'
export * from './ui'
export * from './api'
export { AppHotkeyProvider }
export { WelcomeTabComponent }
export { AppRoot }
export { TabBody } from './components/tabBody.component.tsx'
export type { TabBodyProps } from './components/tabBody.component.tsx'
export { TabHeader, TAB_DRAG_GROUP, buildTabHeaderMenu } from './components/tabHeader.component'
export type { TabHeaderProps } from './components/tabHeader.component'
export { TitleBar } from './components/titleBar.component'
export type { TitleBarProps } from './components/titleBar.component'
export { WindowControls, maximizeOnDoubleClick, inTauri } from './components/windowControls.component'
export { StartPage } from './components/startPage.component'
export { SafeModeModal } from './components/safeModeModal.component'
export { ConfirmModal, showConfirmModal } from './components/confirmModal.component'
export type { ConfirmModalProps, ConfirmModalResult } from './components/confirmModal.component'
export type { SafeModeModalProps } from './components/safeModeModal.component'
export { TransfersMenu } from './components/transfersMenu.component'
export type { TransfersMenuProps } from './components/transfersMenu.component'
export { SplitTabView } from './components/splitTab.view'
export { WelcomeTabView } from './components/welcomeTab.view'
export { RenameTabModal } from './components/renameTabModal.component.tsx'
export { UnlockVaultModal } from './components/unlockVaultModal.component.tsx'
export type { UnlockVaultResult } from './components/unlockVaultModal.component.tsx'
export { iconClass, fontAwesomeToNerdFont, nerdFontNameForFontAwesome, loadNerdFontGlyphs, NERD_FONT_SETS, NERD_FONT_FAMILY, NERD_FONT_MONO_FAMILY } from './icons'
export type { NerdFontGlyph } from './icons'
export { IconPicker, IconPickerModal } from './components/iconPicker.component'
export type { IconPickerProps, IconPickerModalProps } from './components/iconPicker.component'

// Deprecations
export type { ToolbarButton as IToolbarButton, HotkeyDescription as IHotkeyDescription } from './api'

/**
 * The Solid UI layer on its own (modal host, toasts, i18n): no providers,
 * its services are `providedIn: 'root'`. Kept as a separate plugin for tests
 * and for the frontend's dev shell.
 */
export const coreUIPlugin = definePlugin({
    id: 'tabby-core-ui',
    providers: [],
})

const PROVIDERS: Provider[] = [
    { provide: HotkeyProvider, useClass: AppHotkeyProvider, multi: true },
    { provide: Theme, useClass: NewTheme, multi: true },
    { provide: ConfigProvider, useClass: CoreConfigProvider, multi: true },
    { provide: TabRecoveryProvider, useExisting: SplitTabRecoveryProvider, multi: true },
    { provide: CLIHandler, useClass: ProfileCLIHandler, multi: true },
    { provide: CLIHandler, useClass: LastCLIHandler, multi: true },
    { provide: FileProvider, useClass: VaultFileProvider, multi: true },
    { provide: ProfileProvider, useExisting: SplitLayoutProfilesService, multi: true },
    { provide: CommandProvider, useExisting: CoreCommandProvider, multi: true },
    { provide: CommandProvider, useExisting: TaskCompletionCommandProvider, multi: true },
    { provide: ROOT_COMPONENT, useValue: AppRoot },
]

/** Was `AppModule.showSelector()` */
async function showProfileSelector (injector: Injector, provider: ProfileProvider<Profile>): Promise<void> {
    const selector = injector.get(SelectorService)
    const profilesService = injector.get(ProfilesService)
    const translate = injector.get(TranslateService)
    if (selector.active) {
        return
    }
    const profiles = (await profilesService.getProfiles()).filter(x => !x.isTemplate && x.type === provider.id)
    const options: SelectorOption<void>[] = profiles.map(p => ({
        ...profilesService.selectorOptionForProfile(p),
        callback: () => profilesService.openNewTabForProfile(p),
    }))
    if (provider instanceof QuickConnectProfileProvider) {
        options.push({
            name: translate.instant('Quick connect'),
            freeInputPattern: translate.instant('Connect to "%s"...'),
            icon: 'nf nf-fa-arrow_right',
            description: `(${provider.name.toUpperCase()})`,
            callback: query => {
                const p = profilesService.quickConnectWith(provider, query)
                if (p) {
                    profilesService.openNewTabForProfile(p)
                }
            },
        })
    }
    await selector.show(translate.instant('Select profile'), options)
}

/** Was `AppModule.showGroupSelector()` */
async function showGroupSelector (injector: Injector, group: PartialProfileGroup<ProfileGroup>): Promise<void> {
    const selector = injector.get(SelectorService)
    const profilesService = injector.get(ProfilesService)
    if (selector.active) {
        return
    }
    const options: SelectorOption<void>[] = (group.profiles ?? []).map(p => ({
        ...profilesService.selectorOptionForProfile(p),
        callback: () => profilesService.openNewTabForProfile(p),
    }))
    await selector.show(injector.get(TranslateService).instant('Select profile'), options)
}

/**
 * Startup wiring that used to live in the `AppModule` constructor and in the
 * non-visual parts of `AppRootComponent`.
 */
function bootstrapCore (injector: Injector): void {
    const app = injector.get(AppService)
    const config = injector.get(ConfigService)
    const platform = injector.get(PlatformService)
    const hotkeys = injector.get(HotkeysService)
    // Eager: it runs the commands bound to hotkeys
    injector.get(CommandService)
    const profilesService = injector.get(ProfilesService)
    const hostWindow = injector.get(HostWindowService)
    const logger = injector.get(LogService).create('main')
    // Eagerly created as before: they react to config changes on their own
    injector.get(LocaleService)
    injector.get(ThemesService)

    const profileReconnect = injector.get(ProfileReconnectService)
    app.tabsRecovered$.subscribe(() => void profileReconnect.restore())

    logger.info('v', platform.getAppVersion())

    app.ready$.subscribe(() => {
        lastValueFrom(config.ready$).then(() => {
            if (config.store.enableWelcomeTab) {
                app.openNewTabRaw({ type: WelcomeTabComponent })
            }
        })
    })

    platform.setErrorHandler(err => {
        console.error('Unhandled exception:', err)
    })

    hotkeys.hotkey$.subscribe(async hotkey => {
        if (hotkey.startsWith('profile.')) {
            const id = hotkey.substring(hotkey.indexOf('.') + 1)
            const profiles = await profilesService.getProfiles()
            const profile = profiles.find(x => ProfilesService.getProfileHotkeyName(x) === id)
            if (profile) {
                profilesService.openNewTabForProfile(profile)
            }
        } else if (hotkey.startsWith('profile-selectors.')) {
            const id = hotkey.substring(hotkey.indexOf('.') + 1)
            const provider = profilesService.getProviders().find(x => x.id === id)
            if (provider) {
                showProfileSelector(injector, provider).catch(() => null)
            }
        } else if (hotkey.startsWith('group-selectors.')) {
            const id = hotkey.substring(hotkey.indexOf('.') + 1)
            const groups = await profilesService.getProfileGroups({ includeProfiles: true })
            const group = groups.find(x => x.id === id)
            if (group) {
                showGroupSelector(injector, group).catch(() => null)
            }
        } else if (hotkey.startsWith('tab-')) {
            const index = parseInt(hotkey.split('-')[1])
            if (index <= app.tabs.length) {
                app.selectTab(app.tabs[index - 1])
            }
        }
    })

    // Commit an in-progress MRU traversal when a modifier key is released
    hotkeys.keyEvent$.subscribe(event => {
        if (!(event instanceof KeyboardEvent) || event.type !== 'keyup') {
            return
        }
        if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
            app.commitMRUTraversal()
        }
    })

    hostWindow.windowCloseRequest$.subscribe(() => {
        app.closeWindow()
    })

    // The safe mode notice and the periodic update check (whose result shows
    // in the tab bar) are in AppRoot

    lastValueFrom(config.ready$).then(() => {
        app.emitReady()
    })

    // While the window is being resized, suppress the split-pane layout transition
    let resizeEndTimeout: any = null
    window.addEventListener('resize', () => {
        document.body.classList.add('resizing')
        if (resizeEndTimeout) {
            clearTimeout(resizeEndTimeout)
        }
        resizeEndTimeout = setTimeout(() => {
            document.body.classList.remove('resizing')
        }, 200)
    })
}

/**
 * The tabby-core plugin. A platform plugin (tabby-tauri, tabby-web) must
 * provide `PlatformService`, `HostAppService`, `HostWindowService`,
 * `LogService`, `UpdaterService`, `DockingService` and `Backend`.
 */
export const corePlugin = definePlugin({
    id: 'tabby-core',
    imports: [coreUIPlugin],
    providers: PROVIDERS,
    bootstrap: bootstrapCore,
})

export default corePlugin
