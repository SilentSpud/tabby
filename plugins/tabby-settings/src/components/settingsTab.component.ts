import * as yaml from 'js-yaml'
import {
    Injectable,
    Injector,
    Inject,
    ConfigService,
    BaseTabComponent,
    HostAppService,
    Platform,
    HomeBaseService,
    UpdaterService,
    PlatformService,
    HostWindowService,
    AppService,
    LocaleService,
    TranslateService,
    Version,
    NotificationsService,
    VaultService,
    deepEqual,
    serializeConfig,
    _,
} from 'tabby-core'
import type { CLICommandStatus, StoredVault } from 'tabby-core'

import { SettingsTabProvider } from '../api'
import { ReleaseNotesComponent } from './releaseNotesTab.component'
import { SettingsTabView } from './settingsTab.view'

/**
 * The settings tab (tab model). Its view is {@link SettingsTabView}.
 * @hidden
 */
@Injectable()
export class SettingsTabComponent extends BaseTabComponent {
    static view = SettingsTabView
    static hostTag = 'settings-tab'

    allLanguages = LocaleService.allLanguages
    settingsProviders: SettingsTabProvider[]
    configDefaults: string

    /** Id of the visible page (`application`, `config-file`, or a provider id); an input */
    get activeTab (): string { this.pageState.track(); return this._activeTab }
    set activeTab (value: string) { this._activeTab = value || 'application'; this.pageState.bump() }
    private _activeTab = 'application'

    get isShellIntegrationInstalled (): boolean { this.pageState.track(); return this._shellIntegrationInstalled }
    private _shellIntegrationInstalled = false

    /** `null` where the installer or package puts `tabby` on PATH */
    get cliCommand (): CLICommandStatus|null { this.pageState.track(); return this._cliCommand }
    private _cliCommand: CLICommandStatus|null = null

    get checkingForUpdate (): boolean { this.pageState.track(); return this._checkingForUpdate }
    private _checkingForUpdate = false

    get updateAvailable (): boolean { this.pageState.track(); return this._updateAvailable }
    private _updateAvailable = false

    private pageState = new Version('settings-tab')
    private saveTimer: any = null
    private pendingRestart = false

    constructor (
        public config: ConfigService,
        public hostApp: HostAppService,
        public hostWindow: HostWindowService,
        public homeBase: HomeBaseService,
        public platform: PlatformService,
        public locale: LocaleService,
        public updater: UpdaterService,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private vault: VaultService,
        @Inject(SettingsTabProvider) settingsProviders: SettingsTabProvider[],
        injector: Injector,
    ) {
        super(injector)
        this.setTitle(translate.instant(_('Settings')))
        this.settingsProviders = config.enabledServices(settingsProviders)
            .filter(x => !!x.getComponentType())
            .sort((a, b) => a.weight - b.weight + a.title.localeCompare(b.title))
        this.configDefaults = serializeConfig(config.getDefaults())
    }

    async onInit (): Promise<void> {
        await this.refreshShellIntegration()
        this._cliCommand = await this.platform.getCLICommandStatus().catch(() => null)
        this.pageState.bump()
    }

    /** macOS with tabs not on top: the traffic lights overlap the nav */
    get padWindowControls (): boolean {
        return this.hostApp.platform === Platform.macOS
            && this.config.store.appearance.tabsLocation !== 'top'
    }

    async toggleShellIntegration (): Promise<void> {
        if (!this._shellIntegrationInstalled) {
            await this.platform.installShellIntegration()
        } else {
            await this.platform.uninstallShellIntegration()
        }
        await this.refreshShellIntegration()
    }

    async toggleCLICommand (): Promise<void> {
        try {
            this._cliCommand = this._cliCommand?.installed
                ? await this.platform.uninstallCLICommand()
                : await this.platform.installCLICommand()
        } catch (error) {
            // Also a cancelled password prompt on macOS
            this.notifications.error(this.translate.instant(_('Could not change the \'tabby\' command')), String(error?.message ?? error))
        }
        this.pageState.bump()
    }

    onDestroy (): void {
        this.flushSave()
        this.config.save()
        super.onDestroy()
    }

    restartApp (): void {
        this.hostApp.relaunch()
    }

    /** Debounced `config.save()` (was `@debounce(500) saveConfiguration`) */
    saveConfiguration (requireRestart?: boolean): void {
        this.pendingRestart ||= !!requireRestart
        clearTimeout(this.saveTimer)
        this.saveTimer = setTimeout(() => this.flushSave(), 500)
    }

    /** Runs a pending debounced save now */
    flushSave (): void {
        if (this.saveTimer === null) {
            return
        }
        clearTimeout(this.saveTimer)
        this.saveTimer = null
        this.config.save()
        if (this.pendingRestart) {
            this.pendingRestart = false
            this.config.requestRestart()
        }
    }

    readConfigFile (): string {
        return this.config.readRaw()
    }

    /** Saves `content`, edited from the text `loaded`; a vault left as it was there stays as it is now */
    async saveConfigFile (content: string, loaded: string): Promise<void> {
        if (!isValidYAML(content)) {
            return
        }
        const edited = yaml.load(content) as any
        // An encrypted config can't do without a vault, so removing just that is no edit
        const replacesVault = !deepEqual(edited?.vault, (yaml.load(loaded) as any)?.vault) && !(edited?.encrypted && !edited.vault)
        if (edited?.encrypted) {
            // Unlocked here, so that no dialog holds up other vault changes
            await (replacesVault ? this.unlockEditedVault(edited.vault) : this.vault.load())
        }
        await this.vault.runExclusive(async () => {
            if (edited && !replacesVault) {
                edited.vault = (yaml.load(this.config.readRaw()) as any)?.vault
            }
            const previous = this.vault.store
            if (edited?.encrypted && replacesVault) {
                // Saving encrypts the config into the vault in use
                this.vault.setStore(edited.vault)
            }
            try {
                await this.config.writeRaw(serializeConfig(edited))
            } catch (error) {
                this.vault.setStore(previous!)
                throw error
            }
        })
    }

    /** The remembered passphrase may be the current vault's: asks once more if it was tried */
    private async unlockEditedVault (stored: StoredVault): Promise<void> {
        const wasOpen = this.vault.isOpen()
        await this.vault.decrypt(stored).catch(error => {
            if (!wasOpen) {
                throw error
            }
            return this.vault.decrypt(stored)
        })
    }

    showConfigFile (): void {
        this.platform.showItemInFolder(this.platform.getConfigPath()!)
    }

    async checkForUpdates (): Promise<void> {
        this._checkingForUpdate = true
        this.pageState.bump()
        try {
            this._updateAvailable = await this.updater.check()
        } finally {
            this._checkingForUpdate = false
            this.pageState.bump()
        }
    }

    showReleaseNotes (): void {
        this.app.openNewTabRaw({
            type: ReleaseNotesComponent,
        })
    }

    private async refreshShellIntegration () {
        this._shellIntegrationInstalled = await this.platform.isShellIntegrationInstalled()
        this.pageState.bump()
    }
}

export function isValidYAML (content: string): boolean {
    try {
        yaml.load(content)
        return true
    } catch {
        return false
    }
}
