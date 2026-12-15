import 'source-sans-pro/source-sans-pro.css'
import 'source-code-pro/source-code-pro.css'
import '@xterm/xterm/css/xterm.css'
import './styles/index.css'
import '../../plugins/tabby-core/src/ui/solidui/solidui.css'
import themeCss from '../../plugins/tabby-core/src/theme.new.css?inline'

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
import { disablePrinting } from './noPrint'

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

disablePrinting()

let demoState: import('./demo').DemoState|null = null

interface PlatformChoice {
    plugin: PluginDefinition
    /** Platform providers for built-in packages (tabby-terminal, tabby-local) */
    extras?: PluginDefinition[]
    backend: BootBackend
    prepare?: () => Promise<Partial<BootstrapData>>
    inTauri: boolean
}

/**
 * The Tauri platform inside the app, or the browser stub platform
 * under `vite dev` in a browser. Each is its own chunk.
 */
async function loadPlatform (): Promise<PlatformChoice> {
    const override = (globalThis as any).__TABBY_BACKEND__ as BootBackend|undefined
    if (import.meta.env.MODE === 'demo') {
        // Fakes the Tauri runtime, so the branch below loads the real desktop platform
        const demo = await import('./demo')
        demoState = demo.installDemo()
    }
    if ((globalThis as any).__TAURI_INTERNALS__) {
        const tauri = await import('tabby-tauri')
        tauri.forwardConsoleToLog()
        registerSharedModule('tabby-tauri', tauri)
        // SSH importers, private key locator and SFTP "edit locally"; imports the tabby-local integrations
        const integrations = await import('tabby-tauri/integrations')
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
    if (demoState) {
        const state = demoState
        import('./demo').then(demo => demo.startDemo(result.injector, state)).catch(error => {
            console.error('Demo scenario failed:', error)
        })
    } else if (platform.inTauri) {
        import('./probes').then(probes => probes.runProbes(result.injector)).catch(error => {
            console.error('Probes failed:', error)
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
