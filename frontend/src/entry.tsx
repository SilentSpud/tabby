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
import { version as solidVersion } from 'solid-js/package.json'

import { AppShell } from 'tabby-core'
import { resolveBootBackend } from './boot/backend'
import { boot } from './boot/boot'
import { registerSharedModule } from './boot/importMap'
import { BUILTIN_PLUGINS } from './builtins'
import { DevShell } from './DevShell'

// Singletons for third-party plugins (see boot/importMap.ts). Ported
// built-in packages (tabby-terminal, tabby-settings, ...) are added here as
// they land in builtins.ts.
registerSharedModule('solid-js', solidJs)
registerSharedModule('@solidjs/web', solidWeb)
registerSharedModule('rxjs', rxjs)
registerSharedModule('rxjs/operators', rxjsOperators)
registerSharedModule('tabby-core', tabbyCore)

/**
 * The default theme until ThemesService is ported: it will own this
 * `<style>` element and swap its contents (`Theme.css`).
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
    location.hash = ''
    applyDefaultTheme()
    const root = document.querySelector<HTMLElement>('app-root')!
    const result = await boot({
        backend: resolveBootBackend(),
        builtins: BUILTIN_PLUGINS,
        hostVersions: { 'solid-js': solidVersion, '@solidjs/web': solidVersion },
        onProgress: setProgress,
        mount: injector => {
            root.querySelector('.preload-logo')?.remove()
            return solidWeb.render(() => <AppShell injector={injector} fallback={DevShell} />, root)
        },
    })
    console.log('Started with plugins:', result.plugins.map(x => x.id), result.safeMode ? '(safe mode)' : '')
    for (const failure of result.failures) {
        console.warn(`Plugin ${failure.plugin.packageName} was not loaded:`, failure.error)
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
    message.textContent = String(error?.stack ?? error)
    document.querySelector('.preload-logo > div')?.append(message)
})
