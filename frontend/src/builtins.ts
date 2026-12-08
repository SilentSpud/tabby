import { coreUIPlugin, corePlugin, definePlugin, TranslateService, type PluginDefinition } from 'tabby-core'
import terminalPlugin from 'tabby-terminal'
import localPlugin from 'tabby-local'
import { BOOTSTRAP_DATA, type BootstrapData } from './boot/boot'
import { pickLanguage, poLoader } from './boot/locale'
import linkifierPlugin from 'tabby-linkifier'
import communityColorSchemesPlugin from 'tabby-community-color-schemes'
import settingsPlugin from 'tabby-settings'
import pluginManagerPlugin from 'tabby-plugin-manager'
import sshPlugin from 'tabby-ssh'
import telnetPlugin from 'tabby-telnet'
import serialPlugin from 'tabby-serial'
import autoSudoPasswordPlugin from 'tabby-auto-sudo-password'
import betterSidebarPlugin from 'tabby-better-sidebar'

/**
 * Wiring that belongs to the frontend itself: translations from `locale/*.po`
 * and the initial language (was LocaleService's job at startup).
 */
export const frontendPlugin = definePlugin({
    id: 'tabby-frontend',
    imports: [coreUIPlugin],
    async bootstrap (injector) {
        const translate = injector.get(TranslateService)
        const data = injector.get<BootstrapData>(BOOTSTRAP_DATA)
        translate.setLoader(poLoader)
        await translate.use(pickLanguage(data.config.language))
    },
})

/**
 * Built-in plugins, imported statically and bundled with the app
 * (CONTRACTS 3.5), in dependency order. `platform` is the platform plugin
 * (tabby-tauri's `tauriPlugin`, or `browserPlatformPlugin` under `vite dev`
 * in a browser); entry.tsx picks it.
 *
 * Ported packages add their `definePlugin()` default export after core, e.g.
 * `import terminal from 'tabby-terminal'`. Still on Angular and therefore not
 * listed: none. tabby-tauri's `tauriIntegrationsPlugin` comes in
 * through `platformExtras`.
 *
 * The order matters only for non-multi providers (the last one wins) and
 * for the order `bootstrap()` hooks run in. The frontend plugin comes first
 * so the UI language is set before core's bootstrap opens the first tab.
 */
export function builtinPlugins (platform: PluginDefinition, platformExtras: PluginDefinition[] = []): PluginDefinition[] {
    return [
        frontendPlugin,
        corePlugin,
        platform,
        terminalPlugin,
        localPlugin,
        linkifierPlugin,
        communityColorSchemesPlugin,
        settingsPlugin,
        pluginManagerPlugin,
        sshPlugin,
        telnetPlugin,
        serialPlugin,
        autoSudoPasswordPlugin,
        betterSidebarPlugin,
        ...platformExtras,
    ]
}
