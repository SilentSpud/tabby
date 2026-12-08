import { Injectable, Injector, Inject, Optional } from 'tabby-core'
import { listen, emit } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { ReplaySubject, Observable } from 'rxjs'
import { HostAppService, Platform, CLIHandler, CLIEvent, Backend, BOOTSTRAP_DATA, hostInfo } from 'tabby-core'
import type { BootstrapData } from 'tabby-core'
import { CLIArgv, normalizeCLIEvent, RawCLIEvent } from '../cli'
import { TauriHostWindow } from './hostWindow.service'

/**
 * Emitted by the app shell (src-tauri `windows::handle_second_instance`) for a second instance,
 * a `tabby://` URL opened while running, or a macOS `open-url`: `{ argv, cwd, secondInstance }`,
 * with `argv` already parsed (see `normalizeCLIEvent`). The startup command line comes from
 * `app_ready` instead (`BOOTSTRAP_DATA.cli`).
 */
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
    private cliEvent = new ReplaySubject<CLIEvent>()

    /** Every CLI event this window dispatched to the `CLIHandler`s (replayed to late subscribers) */
    get cliEvent$ (): Observable<CLIEvent> { return this.cliEvent }

    constructor (
        private hostWindow: TauriHostWindow,
        private backend: Backend,
        private injector: Injector,
        @Optional() @Inject(BOOTSTRAP_DATA) private bootstrapData: (BootstrapData & { cli?: unknown, openPreferences?: boolean })|null,
    ) {
        super(injector)

        listen(PREFERENCES_MENU_EVENT, () => this.settingsUIRequest.next()).catch(() => null)

        listen<{ source?: string }>(CONFIG_CHANGE_EVENT, event => {
            if (event.payload?.source === this.hostWindow.window.label) {
                return
            }
            this.configChangeBroadcast.next()
        }).catch(() => null)

        // The app shell sends CLI events to one window (the last one opened), like Electron
        listen<RawCLIEvent>(CLI_EVENT, event => this.handleCLIEvent(event.payload, true)).catch(() => null)
    }

    newWindow (): void {
        // `app_new_window` (src-tauri): same window setup, labels and docking as the first one
        invoke('app_new_window').catch(error => this.logger.error('Could not open a new window:', error))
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
        // The command line this window was opened with (startup argv, or a second instance
        // that found no window), from `app_ready`
        if (this.bootstrapData?.cli) {
            this.handleCLIEvent(this.bootstrapData.cli as RawCLIEvent, false)
        }
        if (this.bootstrapData?.openPreferences) {
            this.settingsUIRequest.next()
        }
    }

    relaunch (): void {
        // `app_relaunch` (src-tauri) instead of `@tauri-apps/plugin-process`
        invoke('app_relaunch').catch(error => this.logger.error('Relaunch failed:', error))
    }

    quit (): void {
        this.logger.info('Quitting')
        invoke('app_quit').catch(error => this.logger.error('Exit failed:', error))
    }

    private handleCLIEvent (raw: RawCLIEvent, secondInstance: boolean) {
        const event = normalizeCLIEvent(raw, hostInfo.homedir || '/', secondInstance)
        if (event) {
            this.dispatchCLI(event.argv, event.cwd, event.secondInstance)
        }
    }

    private dispatchCLI (argv: CLIArgv, cwd: string, secondInstance: boolean) {
        (async () => {
            const event: CLIEvent = { argv: argv as CLIEvent['argv'], cwd, secondInstance }
            this.logger.info('CLI arguments received:', event)
            this.cliEvent.next(event)

            if (secondInstance) {
                this.hostWindow.bringToFront()
            }

            const cliHandlers = [...this.injector.getAll(CLIHandler)]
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
