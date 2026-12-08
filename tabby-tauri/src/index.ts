import { APP_INITIALIZER, NgModule } from '@angular/core'
import { Effect, getAllWindows } from '@tauri-apps/api/window'
import { register as registerShortcut, unregisterAll as unregisterAllShortcuts } from '@tauri-apps/plugin-global-shortcut'
import {
    Backend, PlatformService, LogService, UpdaterService, DockingService, HostAppService, ThemesService,
    Platform, AppService, ConfigService, WIN_BUILD_FLUENT_BG_SUPPORTED, isWindowsBuild, HostWindowService,
    HotkeyProvider, ConfigProvider, FileProvider, TabProgress, CommandProvider,
} from 'tabby-core'
import { TerminalDecorator } from 'tabby-terminal'
import { SSHProfileImporter, AutoPrivateKeyLocator } from 'tabby-ssh'
import { ShellProvider, UACService } from 'tabby-local'
import { auditTime } from 'rxjs'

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
import { TauriUACService } from './services/uac.service'
import { TauriShellIntegrationService } from './services/shellIntegration.service'

import { TauriHotkeyProvider } from './hotkeys'
import { toTauriAccelerator } from './globalHotkey'
import { TauriConfigProvider } from './config'
import { TauriEditSFTPContextMenu } from './sftpContextMenu'
import { TauriExportTerminalContextMenu } from './terminalContextMenu'
import { TauriOpenSSHImporter, TauriPrivateKeyLocator, TauriStaticFileImporter } from './sshImporters'
import { TauriPathDropDecorator } from './pathDrop'
import { TauriShellProvider } from './shells'

/**
 * The one Backend instance. The bootstrap may `await prepareTauriHost(tauriBackend)` before
 * creating the Angular app so the synchronous host facts are filled in from the start;
 * otherwise the APP_INITIALIZER below does it.
 */
export const tauriBackend = new TauriBackend(tauriIPC)

@NgModule({
    providers: [
        { provide: Backend, useValue: tauriBackend },
        {
            provide: APP_INITIALIZER,
            multi: true,
            useFactory: (backend: Backend) => () => prepareTauriHost(backend),
            deps: [Backend],
        },
        { provide: PlatformService, useExisting: TauriPlatformService },
        { provide: HostWindowService, useExisting: TauriHostWindow },
        { provide: HostAppService, useExisting: TauriHostAppService },
        { provide: LogService, useClass: TauriLogService },
        { provide: UpdaterService, useClass: TauriUpdaterService },
        { provide: DockingService, useClass: TauriDockingService },
        { provide: HotkeyProvider, useClass: TauriHotkeyProvider, multi: true },
        { provide: ConfigProvider, useClass: TauriConfigProvider, multi: true },
        { provide: FileProvider, useClass: TauriFileProvider, multi: true },
        { provide: CommandProvider, useExisting: TauriEditSFTPContextMenu, multi: true },
        { provide: CommandProvider, useExisting: TauriExportTerminalContextMenu, multi: true },
        { provide: SSHProfileImporter, useExisting: TauriOpenSSHImporter, multi: true },
        { provide: SSHProfileImporter, useExisting: TauriStaticFileImporter, multi: true },
        { provide: AutoPrivateKeyLocator, useExisting: TauriPrivateKeyLocator, multi: true },
        { provide: ShellProvider, useClass: TauriShellProvider, multi: true },
        { provide: UACService, useClass: TauriUACService },
        { provide: TerminalDecorator, useClass: TauriPathDropDecorator, multi: true },
    ],
})
export default class TauriModule {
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
        config.ready$.toPromise().then(() => {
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
        ;(async () => {
            await unregisterAllShortcuts()
            if (specs.length) {
                await registerShortcut(specs, event => {
                    if (event.state === 'Pressed') {
                        this.toggleWindows()
                    }
                })
            }
        })().catch(err => console.error('Could not register the global hotkey:', err))
    }

    /** Port of the Electron main process' toggle: hide when focused, otherwise show and focus */
    private async toggleWindows () {
        const windows = await getAllWindows()
        const states = await Promise.all(windows.map(async w => ({
            w,
            focused: await w.isFocused(),
            visible: await w.isVisible(),
            minimized: await w.isMinimized(),
        })))
        if (states.some(s => s.focused && s.visible && !s.minimized)) {
            for (const { w } of states) {
                if (this.config.store.appearance.dock === 'off' && this.hostApp.platform !== Platform.macOS) {
                    await w.minimize()
                } else {
                    await w.hide()
                }
            }
        } else {
            for (const { w } of states) {
                await w.show()
                await w.unminimize()
            }
            await this.hostWindow.window.setFocus()
            this.hostWindow.markShown()
        }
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

export { TauriBackend, TauriHostWindow, TauriHostAppService, TauriPlatformService, TauriShellIntegrationService, prepareTauriHost, tauriHost }
export { toTauriAccelerator } from './globalHotkey'
export * from './cli'
