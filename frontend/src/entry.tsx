import 'source-sans-pro/source-sans-pro.css'
import 'source-code-pro/source-code-pro.css'
import '@fortawesome/fontawesome-free/css/solid.css'
import '@fortawesome/fontawesome-free/css/brands.css'
import '@fortawesome/fontawesome-free/css/regular.css'
import '@fortawesome/fontawesome-free/css/fontawesome.css'
import '@xterm/xterm/css/xterm.css'
import './styles/index.scss'
import themeCss from '../../tabby-core/src/theme.new.scss?inline'

import * as solidJs from 'solid-js'
import * as solidWeb from '@solidjs/web'
import * as rxjs from 'rxjs'
import * as rxjsOperators from 'rxjs/operators'
import * as tabbyCore from 'tabby-core'
import * as tabbyTerminal from 'tabby-terminal'
import * as tabbyLocal from 'tabby-local'
import * as tabbySettings from 'tabby-settings'
import * as tabbySsh from 'tabby-ssh'
import { version as solidVersion } from 'solid-js/package.json'

import { AppShell, type PluginDefinition } from 'tabby-core'
import type { BootBackend } from './boot/backend'
import { boot, type BootstrapData } from './boot/boot'
import { registerSharedModule } from './boot/importMap'
import { builtinPlugins } from './builtins'
import { DevShell } from './DevShell'

// Singletons for third-party plugins (see boot/importMap.ts). Ported
// built-in packages (tabby-terminal, tabby-settings, ...) are added here as
// they land in builtins.ts.
registerSharedModule('solid-js', solidJs)
registerSharedModule('@solidjs/web', solidWeb)
registerSharedModule('rxjs', rxjs)
registerSharedModule('rxjs/operators', rxjsOperators)
registerSharedModule('tabby-core', tabbyCore)
registerSharedModule('tabby-terminal', tabbyTerminal)
registerSharedModule('tabby-local', tabbyLocal)
registerSharedModule('tabby-settings', tabbySettings)
registerSharedModule('tabby-ssh', tabbySsh)

interface PlatformChoice {
    plugin: PluginDefinition
    /** Platform providers for built-in packages (tabby-terminal, tabby-local) */
    extras?: PluginDefinition[]
    backend: BootBackend
    prepare?: () => Promise<Partial<BootstrapData>>
    inTauri: boolean
}

/** `vite build --mode web` / `vite --mode web`: the Tabby Web flavour, without Tauri */
const WEB_FLAVOUR = import.meta.env.MODE === 'web'

/**
 * `vite build --mode demo`: the tabby.sh website demo, the browser platform plus
 * tabby-web-demo (a terminal on a v86 VM; the page sets `window.tabbyWebDemoDataPath`)
 */
const DEMO_FLAVOUR = import.meta.env.MODE === 'demo'

/**
 * Tabby Web (tabby-web): in the web flavour, or when the page provides a
 * connector (`window.__connector__`), e.g. `vite dev` inside tabby-web.
 */
async function loadWebPlatform (override?: BootBackend): Promise<PlatformChoice> {
    const web = await import('tabby-web')
    const connector = await web.resolveWebConnector()
    const { plugin, backend } = web.createWebPlatform(connector)
    registerSharedModule('tabby-web', web)
    return { plugin, backend: override ?? backend, inTauri: false }
}

/**
 * The Tauri platform inside the app, Tabby Web with a connector, the browser
 * stub platform under `vite dev` in a browser. Each is its own chunk.
 */
async function loadPlatform (): Promise<PlatformChoice> {
    const override = (globalThis as any).__TABBY_BACKEND__ as BootBackend|undefined
    if (WEB_FLAVOUR) {
        return loadWebPlatform(override)
    }
    if (DEMO_FLAVOUR) {
        const browser = await import('./platform/browser')
        const demo = await import('tabby-web-demo')
        return { plugin: browser.browserPlatformPlugin, extras: [demo.default], backend: override ?? browser.browserBackend, inTauri: false }
    }
    if ((globalThis as any).__connector__) {
        return loadWebPlatform(override)
    }
    if ((globalThis as any).__TAURI_INTERNALS__) {
        const tauri = await import('tabby-tauri')
        tauri.forwardConsoleToLog()
        registerSharedModule('tabby-tauri', tauri)
        // SSH importers, private key locator and SFTP "edit locally"; imports the tabby-local integrations
        const integrations = await import('../../tabby-tauri/src/integrations')
        return {
            plugin: tauri.tauriPlugin,
            extras: [integrations.tauriIntegrationsPlugin],
            backend: override ?? tauri.tauriBackend,
            prepare: () => tauri.prepareTauriBoot(),
            inTauri: true,
        }
    }
    const browser = await import('./platform/browser')
    return { plugin: browser.browserPlatformPlugin, backend: override ?? browser.browserBackend, inTauri: false }
}

/**
 * Shown until ThemesService (created by core's bootstrap) takes this
 * `<style>` element over and swaps its contents (`Theme.css`).
 */
function applyDefaultTheme () {
    let style = document.getElementById('theme-css')
    if (!style) {
        style = document.createElement('style')
        style.id = 'theme-css'
        document.head.append(style)
    }
    style.textContent = themeCss
}

function setProgress (current: number, total: number) {
    const bar = document.querySelector<HTMLElement>('.preload-logo .progress .bar')
    if (bar) {
        bar.style.width = `${100 * current / Math.max(total, 1)}%`
    }
}

async function main () {
    performance.mark('tabby:entry')
    location.hash = ''
    applyDefaultTheme()
    const root = document.querySelector<HTMLElement>('app-root')!
    const platform = await loadPlatform()
    performance.mark('tabby:platform')
    const result = await boot({
        backend: platform.backend,
        prepare: platform.prepare,
        builtins: builtinPlugins(platform.plugin, platform.extras),
        hostVersions: { 'solid-js': solidVersion, '@solidjs/web': solidVersion },
        onProgress: setProgress,
        mount: injector => {
            performance.mark('tabby:plugins')
            root.querySelector('.preload-logo')?.remove()
            return solidWeb.render(() => <AppShell injector={injector} fallback={DevShell} />, root)
        },
    })
    performance.mark('tabby:mounted')
    requestAnimationFrame(() => performance.mark('tabby:first-frame'))
    console.log('Started with plugins:', result.plugins.map(x => x.id), result.safeMode ? '(safe mode)' : '')
    for (const failure of result.failures) {
        console.warn(`Plugin ${failure.plugin.packageName} was not loaded:`, failure.error)
    }
    if (result.failures.length) {
        // Tell the user too: an Angular-era plugin from npm installs fine but cannot load here
        const names = result.failures.map(x => x.plugin.packageName).join(', ')
        const details = result.failures.map(x => String((x.error as Error)?.message ?? x.error)).join('\n')
        setTimeout(() => result.injector.get(tabbyCore.NotificationsService).error(`Some plugins could not be loaded: ${names}`, details), 1000)
    }
    if (!WEB_FLAVOUR && !DEMO_FLAVOUR && platform.inTauri) {
        import('./bootProbe').then(probe => probe.runBootProbe(result.injector)).catch(error => {
            console.error('Boot probe failed:', error)
        })
        import('./connectionsProbe').then(probe => probe.runConnectionsProbe(result.injector)).catch(error => {
            console.error('Connections probe failed:', error)
        })
        import('./sidebarProbe').then(probe => probe.runSidebarProbe(result.injector)).catch(error => {
            console.error('Sidebar probe failed:', error)
        })
        import('./terminalProbe').then(probe => probe.runTerminalProbe(result.injector)).catch(error => {
            console.error('Terminal probe failed:', error)
        })
        import('./perfProbe').then(probe => probe.runPerfProbe(result.injector)).catch(error => {
            console.error('Perf probe failed:', error)
        })
        import('./polishProbe').then(probe => probe.runPolishProbe(result.injector)).catch(error => {
            console.error('Polish probe failed:', error)
        })
    }
    if (import.meta.hot) {
        import.meta.hot.dispose(() => result.dispose())
    }
}

main().catch(error => {
    console.error('Bootstrap failed:', error)
    const bar = document.querySelector<HTMLElement>('.preload-logo .progress .bar')
    bar?.classList.add('failed')
    const message = document.createElement('pre')
    message.className = 'boot-error'
    // WebKit stacks do not include the message
    const cause = error?.cause ? `\nCaused by: ${error.cause}\n${error.cause.stack ?? ''}` : ''
    message.textContent = `${error}\n${error?.stack ?? ''}${cause}`
    document.querySelector('.preload-logo > div')?.append(message)
})
