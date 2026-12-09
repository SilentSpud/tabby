import { Injectable, Logger, LogService, ConfigService, UpdaterService, PlatformService, TranslateService } from 'tabby-core'
import { check as checkForUpdate, Update } from '@tauri-apps/plugin-updater'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { tauriHost } from '../host'
import { isNewerVersion } from '../version'

const UPDATES_URL = 'https://api.github.com/repos/SilentSpud/tabby/releases/latest'

/**
 * Uses `tauri-plugin-updater` (signed bundles) and falls back to the GitHub releases page for
 * builds without updater artifacts (portable, Linux packages, dev).
 */
@Injectable()
export class TauriUpdaterService extends UpdaterService {
    private logger: Logger
    private pluginAvailable = true
    private update_: Update|null = null
    private downloaded: Promise<boolean>|null = null
    private updateURL: string|null = null

    constructor (
        log: LogService,
        config: ConfigService,
        private translate: TranslateService,
        private platform: PlatformService,
    ) {
        super()
        this.logger = log.create('updater')

        if (tauriHost.appInfo?.portable) {
            this.pluginAvailable = false
        }

        config.ready$.toPromise().then(() => {
            if (config.store.enableAutomaticUpdates && !tauriHost.appInfo?.dev) {
                this.check().catch(error => this.logger.warn('Update check failed:', error))
            }
        })
    }

    async check (): Promise<boolean> {
        if (this.pluginAvailable) {
            try {
                this.logger.debug('Checking for updates')
                const update = await checkForUpdate()
                if (!update) {
                    this.logger.info('No updates')
                    return false
                }
                this.logger.info('Update available:', update.version)
                if (this.update_?.version !== update.version) {
                    this.update_ = update
                    this.downloaded = update.download().then(() => true, error => {
                        this.logger.error('Update download failed:', error)
                        return false
                    })
                }
                return this.downloaded!
            } catch (error) {
                this.pluginAvailable = false
                this.logger.info('Updater plugin unavailable, falling back', error)
            }
        }

        this.logger.debug('Checking for updates through fallback method.')
        const response = await fetch(UPDATES_URL)
        const data = await response.json()
        // Only a newer release counts: a dev or nightly build ahead of the last release is up to date
        if (isNewerVersion(data.tag_name, this.platform.getAppVersion())) {
            this.logger.info('Update available')
            this.updateURL = data.html_url
            return true
        }
        this.logger.info('No updates')
        return false
    }

    async update (): Promise<void> {
        if (!this.update_) {
            if (this.updateURL) {
                await openUrl(this.updateURL)
            }
            return
        }
        if ((await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant('Installing the update will close all tabs and restart Tabby.'),
                buttons: [
                    this.translate.instant('Update'),
                    this.translate.instant('Cancel'),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0) {
            if (!await this.downloaded) {
                return
            }
            await this.update_.install()
            // `app_relaunch` (src-tauri) instead of `@tauri-apps/plugin-process`
            await invoke('app_relaunch')
        }
    }
}
