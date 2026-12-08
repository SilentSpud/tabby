import { coreUIPlugin, definePlugin, TranslateService, type PluginDefinition } from 'tabby-core'
import { BOOTSTRAP_DATA, type BootstrapData } from './boot/boot'
import { pickLanguage, poLoader } from './boot/locale'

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
 * (CONTRACTS 3.5). Ported packages add their `definePlugin()` default export
 * here, in dependency order, e.g.:
 *
 * ```ts
 * import core from 'tabby-core'
 * import terminal from 'tabby-terminal'
 * ```
 *
 * The order matters only for non-multi providers (the last one wins) and
 * for the order `bootstrap()` hooks run in.
 */
export const BUILTIN_PLUGINS: PluginDefinition[] = [
    coreUIPlugin,
    frontendPlugin,
]
