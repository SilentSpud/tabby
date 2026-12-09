import { Effect } from '@tauri-apps/api/window'
import {
    Backend, PlatformService, LogService, UpdaterService, DockingService, HostAppService, ThemesService,
    Platform, AppService, ConfigService, WIN_BUILD_FLUENT_BG_SUPPORTED, isWindowsBuild, HostWindowService,
    HotkeyProvider, ConfigProvider, FileProvider, Injectable, definePlugin, corePlugin,
} from 'tabby-core'
import type { BootstrapData, Provider, TabProgress } from 'tabby-core'
import { auditTime, lastValueFrom } from 'rxjs'

import { TauriBackend } from './backend'
import { tauriIPC } from './ipc'
import { prepareTauriHost, tauriHost } from './host'
import { TauriPlatformService } from './services/platform.service'
import { TauriLogService } from './services/log.service'
import { TauriUpdaterService } from './services/updater.service'
import { TauriDockingService } from './services/docking.service'
import { TauriHostWindow } from './services/hostWindow.service'
import { TauriFileProvider } from './services/fileProvider.service'
import { TauriHostAppService } from './services/hostApp.service'
import { TauriDockMenuService } from './services/dockMenu.service'
import { TauriShellIntegrationService } from './services/shellIntegration.service'

import { TauriHotkeyProvider } from './hotkeys'
import { toTauriAccelerator } from './globalHotkey'
import { TauriConfigProvider } from './config'

/** The one Backend instance */
export const tauriBackend = new TauriBackend(tauriIPC)

/** `app_ready` payload (src-tauri/src/commands.rs `Bootstrap`) */
export interface TauriBootstrap {
    config: Record<string, any>
    executable: string
    windowID: string
    isMainWindow: boolean
    userPluginsPath: string
    /** `CliEvent` (src-tauri `state.rs`): the command line this window was opened with */
    cli: unknown
    /** Opened by the macOS "Preferences" menu item while no window existed */
    openPreferences?: boolean
}

/**
 * Host preparation the frontend awaits before it creates the root injector
 * (replaces the Angular APP_INITIALIZER): fills in the synchronous host facts
 * and returns this window's part of `BootstrapData` from `app_ready`.
 */
export async function prepareTauriBoot (backend: Backend = tauriBackend): Promise<Partial<BootstrapData> & { cli?: unknown, openPreferences?: boolean }> {
    await prepareTauriHost(backend)
    const ready = await tauriIPC.invoke<TauriBootstrap>('app_ready')
    return {
        executable: ready.executable,
        // Tauri windows are identified by label; services only compare it
        windowID: ready.windowID as any,
        isMainWindow: ready.isMainWindow,
        userPluginsPath: ready.userPluginsPath,
        cli: ready.cli,
        openPreferences: ready.openPreferences ?? false,
    }
}

/** Platform services that only need tabby-core */
export const TAURI_PROVIDERS: Provider[] = [
    { provide: Backend, useValue: tauriBackend },
    { provide: PlatformService, useExisting: TauriPlatformService },
    { provide: HostWindowService, useExisting: TauriHostWindow },
    { provide: HostAppService, useExisting: TauriHostAppService },
    { provide: LogService, useClass: TauriLogService },
    { provide: UpdaterService, useClass: TauriUpdaterService },
    { provide: DockingService, useClass: TauriDockingService },
    { provide: HotkeyProvider, useClass: TauriHotkeyProvider, multi: true },
    { provide: ConfigProvider, useClass: TauriConfigProvider, multi: true },
    { provide: FileProvider, useClass: TauriFileProvider, multi: true },
]

/**
 * What the Angular `TauriModule` constructor did: window effects, the global
 * hotkey, docking, the dock menu and the taskbar progress bar follow config
 * and tabs. Created once by the plugin's `bootstrap`.
 */
@Injectable()
export class TauriWindowController {
    private registeredHotkeys = ''

    constructor (
        private config: ConfigService,
        private hostApp: TauriHostAppService,
        private hostWindow: TauriHostWindow,
        docking: DockingService,
        themeService: ThemesService,
        app: AppService,
        dockMenu: TauriDockMenuService,
    ) {
        lastValueFrom(config.ready$).then(() => {
            docking.dock()
            hostWindow.windowShown$.subscribe(() => {
                docking.dock()
            })
            this.registerGlobalHotkey()
            this.updateVibrancy()
            this.updateDarkMode()
            dockMenu.update()
        })

        config.changed$.subscribe(() => {
            this.registerGlobalHotkey()
            this.updateVibrancy()
            this.updateDarkMode()
        })

        themeService.themeChanged$.subscribe(theme => {
            if (hostApp.platform === Platform.macOS) {
                hostWindow.setTrafficLightPosition(
                    theme.macOSWindowButtonsInsetX ?? 14,
                    theme.macOSWindowButtonsInsetY ?? 11,
                )
            }
        })

        let lastProgress: TabProgress = null
        app.tabOpened$.subscribe(tab => {
            tab.progress$.pipe(auditTime(250)).subscribe(progress => {
                if (lastProgress === progress) {
                    return
                }
                if (progress === 'indeterminate') {
                    hostWindow.setProgressBar(2)
                } else if (progress !== null) {
                    hostWindow.setProgressBar(progress / 100.0)
                } else {
                    hostWindow.setProgressBar(-1)
                }
                lastProgress = progress
            })
        })
    }

    /** The shortcut is process-wide, so only the main window registers it */
    private registerGlobalHotkey () {
        if (!this.hostWindow.isMainWindow) {
            return
        }
        let value = this.config.store.hotkeys['toggle-window'] || []
        if (typeof value === 'string') {
            value = [value]
        }
        const specs: string[] = []
        value.forEach((item: string | string[]) => {
            item = typeof item === 'string' ? [item] : item
            try {
                specs.push(toTauriAccelerator(item[0]))
            } catch (err) {
                console.error('Could not register the global hotkey:', err)
            }
        })

        const key = specs.join('|')
        if (key === this.registeredHotkeys) {
            return
        }
        this.registeredHotkeys = key
        // The shortcut and the show/hide toggle (quake mode) live in Rust
        // (src-tauri/src/hotkey.rs); it returns the specs it could not register
        tauriIPC.invoke<string[]>('app_register_global_hotkey', { specs }).then(failed => {
            if (failed.length) {
                console.error('Could not register the global hotkey:', failed)
            }
        }).catch(err => console.error('Could not register the global hotkey:', err))
    }

    private updateVibrancy () {
        const { vibrancy, opacity } = this.config.store.appearance
        let vibrancyType = this.config.store.appearance.vibrancyType
        if (this.hostApp.platform === Platform.Windows && !isWindowsBuild(WIN_BUILD_FLUENT_BG_SUPPORTED)) {
            vibrancyType = null
        }
        const window = this.hostWindow.window
        let effects: Effect[] = []
        if (vibrancy) {
            if (this.hostApp.platform === Platform.macOS) {
                effects = [Effect.UnderWindowBackground]
            } else if (this.hostApp.platform === Platform.Windows) {
                effects = vibrancyType === 'fluent' ? [Effect.Acrylic] : vibrancyType ? [Effect.Blur] : []
            }
        }
        ;(effects.length ? window.setEffects({ effects }) : window.clearEffects()).catch(() => null)

        this.hostWindow.setOpacity(opacity)
    }

    private updateDarkMode () {
        const mode = this.config.store.appearance.colorSchemeMode
        const theme = mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : null
        this.hostWindow.window.setTheme(theme).catch(() => null)
    }
}

/**
 * The Tauri platform plugin (needs only tabby-core). Providers that need
 * tabby-terminal, tabby-ssh or tabby-local live in `./integrations`
 * (`tauriIntegrationsPlugin`, imported as `tabby-tauri/integrations`).
 */
export const tauriPlugin = definePlugin({
    id: 'tabby-tauri',
    imports: [corePlugin],
    providers: TAURI_PROVIDERS,
    async bootstrap (injector) {
        await prepareTauriHost(injector.get(Backend))
        injector.instantiate(TauriWindowController)
    },
})

export default tauriPlugin

export { TauriBackend, TauriHostWindow, TauriHostAppService, TauriPlatformService, TauriShellIntegrationService, prepareTauriHost, tauriHost, tauriIPC }
export { toTauriAccelerator } from './globalHotkey'
export { forwardConsoleToLog } from './consoleLog'
export * from './cli'
