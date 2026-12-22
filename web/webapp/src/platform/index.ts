/**
 * Tabby Web: the platform plugin for running the app in a plain browser,
 * inside the tabby-web server's page, which provides a `WebConnector`
 * (config storage, app version, proxied TCP sockets).
 */
import {
    Backend, ConfigProvider, DockingService, HostAppService, HostWindowService, Injectable, LogService, PlatformService,
    SharedProfileSource, TranslateService, UpdaterService, corePlugin, definePlugin,
} from 'tabby-core'
import type { PluginDefinition, Screen } from 'tabby-core'

import { WebPlatformService } from './platform'
import { ConsoleLogService } from './services/log.service'
import { NullUpdaterService } from './services/updater.service'
import { WebHostWindow } from './services/hostWindow.service'
import { WebHostApp } from './services/hostApp.service'
import { WebConfigProvider } from './config'
import { WebBackend } from './backend'
import { WEB_CONNECTOR, type WebConnector } from './connector'
import { installWebSSH } from './ssh'
import { webSerial } from './serial'
import { TabbyWebSettingsTabProvider } from './hostActions'
import { WebSharedProfiles } from './sharedProfiles'
import { SettingsTabProvider } from 'tabby-settings'

export { WebBackend, WebPlatformService, WebHostApp, WebHostWindow, ConsoleLogService, NullUpdaterService, WebConfigProvider }
export { HTMLFileDownload } from './platform'
export { detectConfigPlatform } from './services/hostApp.service'
export { showContextMenu, closeContextMenu } from 'tabby-core'
export * from './connector'
export { CHOOSE_PORT_PATH, WebSerialAPI, WebSerialStream, webSerial } from './serial'
export type { WebSerial, WebSerialPort } from './serial'
export { createSSHIPC, gatewaySockets, installWebSSH } from './ssh'
export { TabbyWebSettingsTab, TabbyWebSettingsTabProvider } from './hostActions'
export type { OpenSocket, SSHIPC, SSHSocket } from './ssh'

/** A browser tab has no screens to dock to */
@Injectable()
export class WebDockingService extends DockingService {
    dock (): void { }

    getScreens (): Screen[] {
        return []
    }
}

/** Leaves out the serial plugin where the browser has no Web Serial (Firefox, Safari), so no profile offers it */
export function webBuiltinPlugins (plugins: PluginDefinition[], nav: Navigator = navigator): PluginDefinition[] {
    return webSerial(nav) ? plugins : plugins.filter(plugin => plugin.id !== 'tabby-serial')
}

export interface WebPlatform {
    plugin: PluginDefinition
    /** The same instance the plugin provides as `Backend`; the boot sequence reads the config through it */
    backend: WebBackend
}

/**
 * The platform plugin for a connector. Call once per page.
 *
 * ```ts
 * const { plugin, backend } = createWebPlatform(await resolveWebConnector())
 * ```
 */
export function createWebPlatform (connector: WebConnector): WebPlatform {
    const backend = new WebBackend(connector)
    installWebSSH(connector)
    const plugin = definePlugin({
        id: 'tabby-web-platform',
        imports: [corePlugin],
        providers: [
            { provide: WEB_CONNECTOR, useValue: connector },
            { provide: Backend, useValue: backend },
            { provide: PlatformService, useClass: WebPlatformService },
            { provide: LogService, useClass: ConsoleLogService },
            { provide: UpdaterService, useClass: NullUpdaterService },
            { provide: HostWindowService, useClass: WebHostWindow },
            { provide: HostAppService, useClass: WebHostApp },
            { provide: DockingService, useClass: WebDockingService },
            { provide: ConfigProvider, useClass: WebConfigProvider, multi: true },
            ...connector.getHostActions
                ? [{ provide: SettingsTabProvider, useClass: TabbyWebSettingsTabProvider, multi: true }]
                : [],
            ...connector.getSharedProfiles
                ? [{ provide: SharedProfileSource, useClass: WebSharedProfiles, multi: true }]
                : [],
        ],
        bootstrap (injector) {
            const translate = injector.get(TranslateService)
            backend.translate = (key, params) => translate.instant(key, params)
            // bootstrap hooks run in plugin order; let the later ones finish first
            queueMicrotask(() => connector.onAppStarted?.(injector))
        },
    })
    return { plugin, backend }
}
