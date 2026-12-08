import { Injectable, Injector } from 'tabby-core'
import { listen, emit } from '@tauri-apps/api/event'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { getMatches } from '@tauri-apps/plugin-cli'
import { getCurrent as getCurrentDeepLinks, onOpenUrl } from '@tauri-apps/plugin-deep-link'
import { invoke } from '@tauri-apps/api/core'
import { relaunch } from '@tauri-apps/plugin-process'
import { HostAppService, Platform, CLIHandler, CLIEvent, Backend, hostInfo } from 'tabby-core'
import { CLIArgv, cliMatchesToArgv, parseCommandLine, parseTabbyURL } from '../cli'
import { TauriHostWindow } from './hostWindow.service'

/** Emitted by the app shell's single-instance handler: `{ argv: string[], cwd: string }` */
export const CLI_EVENT = 'cli'
/** Emitted by the app shell's macOS app menu */
export const PREFERENCES_MENU_EVENT = 'host:preferences-menu'
/** Broadcast between windows after the config file was written: `{ source: windowLabel }` */
export const CONFIG_CHANGE_EVENT = 'host:config-change'

export function platformFromHostInfo (): Platform {
    return {
        win32: Platform.Windows,
        darwin: Platform.macOS,
        linux: Platform.Linux,
        web: Platform.Web,
    }[hostInfo.platform]
}

@Injectable({ providedIn: 'root' })
export class TauriHostAppService extends HostAppService {
    get platform (): Platform {
        return this.configPlatform
    }

    get configPlatform (): Platform {
        return platformFromHostInfo()
    }

    private ready = false

    constructor (
        private hostWindow: TauriHostWindow,
        private backend: Backend,
        private injector: Injector,
    ) {
        super(injector)

        listen(PREFERENCES_MENU_EVENT, () => this.settingsUIRequest.next()).catch(() => null)

        listen<{ source?: string }>(CONFIG_CHANGE_EVENT, event => {
            if (event.payload?.source === this.hostWindow.window.label) {
                return
            }
            this.configChangeBroadcast.next()
        }).catch(() => null)

        if (this.hostWindow.isMainWindow) {
            // Second instances are forwarded by the single-instance plugin
            listen<{ argv: string[], cwd: string }>(CLI_EVENT, event => {
                const argv = parseCommandLine(event.payload.argv, event.payload.cwd)
                if (argv) {
                    this.dispatchCLI(argv, event.payload.cwd, true)
                }
            }).catch(() => null)

            onOpenUrl(urls => {
                for (const url of urls) {
                    this.handleURL(url, true)
                }
            }).catch(() => null)
        }
    }

    newWindow (): void {
        const label = `main-${Date.now()}`
        const window = new WebviewWindow(label, {
            url: 'index.html',
            title: 'Tabby',
            width: 1000,
            height: 600,
            decorations: this.platform !== Platform.Windows,
            transparent: true,
            visible: false,
        })
        window.once('tauri://error', event => this.logger.error('Could not open a new window:', event.payload)).catch(() => null)
    }

    async saveConfig (data: string): Promise<void> {
        await this.backend.config.write(data)
        await emit(CONFIG_CHANGE_EVENT, { source: this.hostWindow.window.label })
    }

    emitReady (): void {
        if (this.ready) {
            return
        }
        this.ready = true
        this.hostWindow.show().catch(error => this.logger.error('Could not show the window:', error))
        if (this.hostWindow.isMainWindow) {
            this.handleLaunchArguments().catch(error => this.logger.error('Could not process the command line:', error))
        }
    }

    relaunch (): void {
        relaunch().catch(error => this.logger.error('Relaunch failed:', error))
    }

    quit (): void {
        this.logger.info('Quitting')
        // `app_quit` (src-tauri); tauri-plugin-process is not registered
        invoke('app_quit').catch(error => this.logger.error('Exit failed:', error))
    }

    private async handleLaunchArguments (): Promise<void> {
        const cwd = hostInfo.homedir || '/'
        try {
            const matches = await getMatches()
            const argv = cliMatchesToArgv(matches as any, cwd)
            this.dispatchCLI(argv, cwd, false)
        } catch (error) {
            this.logger.debug('No CLI matches:', error)
        }
        try {
            for (const url of await getCurrentDeepLinks() ?? []) {
                this.handleURL(url, false)
            }
        } catch (error) {
            this.logger.debug('No deep links:', error)
        }
    }

    private handleURL (url: string, secondInstance: boolean) {
        const cwd = hostInfo.homedir || '/'
        const argv = parseTabbyURL(url, cwd)
        if (argv) {
            this.dispatchCLI(argv, cwd, secondInstance)
        }
    }

    private dispatchCLI (argv: CLIArgv, cwd: string, secondInstance: boolean) {
        (async () => {
            const event: CLIEvent = { argv: argv as CLIEvent['argv'], cwd, secondInstance }
            this.logger.info('CLI arguments received:', event)

            if (secondInstance) {
                this.hostWindow.bringToFront()
            }

            const cliHandlers = this.injector.get(CLIHandler) as unknown as CLIHandler[]
            cliHandlers.sort((a, b) => b.priority - a.priority)

            let handled = false
            for (const handler of cliHandlers) {
                if (handled && handler.firstMatchOnly) {
                    continue
                }
                if (await handler.handle(event)) {
                    this.logger.info('CLI handler matched:', handler.constructor.name)
                    handled = true
                }
            }
        })()
    }
}
