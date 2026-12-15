import {
    Backend, ConfigService, ConptyProgress, HostAppService, Injectable, LogService, Logger, NotificationsService, Platform, PlatformService,
    TranslateService, WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, isWindowsBuild,
} from 'tabby-core'

function errorMessage (error: unknown): string {
    return String((error as Error | undefined)?.message ?? error)
}

/**
 * The newer ConPTY behind `terminal.useConPTY`: downloaded from nuget.org only once the user
 * agrees, stored per user (docs/conpty.md).
 */
@Injectable({ providedIn: 'root' })
export class BundledConptyService {
    private logger: Logger
    private updating: Promise<void>|null = null
    /** Bumped by disable(): an enable() still downloading then leaves the setting off */
    private disables = 0

    constructor (
        private backend: Backend,
        private config: ConfigService,
        private hostApp: HostAppService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        log: LogService,
    ) {
        this.logger = log.create('conpty')
    }

    /** The desktop app on Windows 10 2004 or later */
    get available (): boolean {
        return !!this.backend.conpty && this.hostApp.platform === Platform.Windows && isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED)
    }

    private setEnabled (value: boolean): void {
        this.config.store.terminal.useConPTY = value
        this.config.save()
    }

    /**
     * Asks before downloading, installs, then turns the setting on. Resolves false, with the
     * setting off, when the user declines, the download or verification fails, or disable()
     * is called meanwhile.
     */
    async enable (onProgress?: (progress: ConptyProgress) => void): Promise<boolean> {
        const conpty = this.backend.conpty
        if (!conpty || !this.available) {
            return false
        }
        const disables = this.disables
        const cancelled = () => this.disables !== disables
        try {
            const status = await conpty.status()
            if (!status.supported) {
                throw new Error(this.translate.instant('The newer ConPTY is not available for this system'))
            }
            if (!status.installed) {
                const { response } = await this.platform.showMessageBox({
                    type: 'warning',
                    message: this.translate.instant('Download the newer ConPTY?'),
                    detail: this.translate.instant(
                        'Tabby will download {size} MB from nuget.org: the Microsoft ConPTY package {version} (conpty.dll and OpenConsole.exe from Windows Terminal, MIT license). It is checked against a pinned checksum and stored in your user profile only, so it works without administrator rights.',
                        { size: (status.downloadSize / 1024 / 1024).toFixed(1), version: status.version },
                    ),
                    buttons: [this.translate.instant('Download'), this.translate.instant('Cancel')],
                    defaultId: 0,
                    cancelId: 1,
                })
                if (response !== 0 || cancelled()) {
                    this.setEnabled(false)
                    return false
                }
                await conpty.install(onProgress)
            }
        } catch (error) {
            this.logger.error('Could not install the newer ConPTY:', error)
            this.setEnabled(false)
            if (!cancelled()) {
                this.notifications.error(this.translate.instant('Could not download the newer ConPTY'), errorMessage(error))
            }
            return false
        }
        if (cancelled()) {
            return false
        }
        this.setEnabled(true)
        return true
    }

    /** Turns the setting off and offers to delete the downloaded files */
    async disable (): Promise<void> {
        this.disables++
        this.setEnabled(false)
        const conpty = this.backend.conpty
        const status = await conpty?.status().catch(() => null)
        if (!conpty || !(status?.installed || status?.previous)) {
            return
        }
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete the downloaded ConPTY?'),
            detail: this.translate.instant('New terminals use the ConPTY built into Windows. Keep the files to turn this back on without downloading them again.'),
            buttons: [this.translate.instant('Delete'), this.translate.instant('Keep')],
            defaultId: 0,
            cancelId: 1,
        })
        if (response !== 0) {
            return
        }
        try {
            if ((await conpty.remove()).pendingRestart) {
                this.notifications.info(this.translate.instant('The downloaded ConPTY is in use and will be deleted the next time Tabby starts'))
            }
        } catch (error) {
            this.notifications.error(this.translate.instant('Could not delete the downloaded ConPTY'), errorMessage(error))
        }
    }

    /**
     * At startup, with the setting on: a release that pins a newer ConPTY downloads it again
     * (the old one goes once it's in). Until then terminals use the system ConPTY.
     */
    ensureCurrent (): Promise<void> {
        this.updating ??= this.update().finally(() => { this.updating = null })
        return this.updating
    }

    private async update (): Promise<void> {
        const conpty = this.backend.conpty
        if (!conpty || this.hostApp.platform !== Platform.Windows) {
            return
        }
        try {
            const status = await conpty.status()
            if (!this.config.store.terminal.useConPTY || !this.available || !status.supported || status.installed) {
                return
            }
            if (!status.previous) {
                // On without a download ever agreed to (an imported config, files deleted by hand)
                this.logger.info('Nothing downloaded, turning the bundled ConPTY off')
                this.setEnabled(false)
                return
            }
            this.logger.info(`Downloading ConPTY ${status.version}`)
            await conpty.install()
        } catch (error) {
            this.logger.error('Could not update the newer ConPTY:', error)
            this.notifications.error(this.translate.instant('Could not download the newer ConPTY'), errorMessage(error))
        }
    }
}
