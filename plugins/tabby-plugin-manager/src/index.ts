/**
 * tabby-plugin-manager: the "Plugins" settings page (search, install,
 * uninstall, enable/disable), as a `definePlugin()` module.
 */
import corePlugin, { definePlugin } from 'tabby-core'
import settingsPlugin, { SettingsTabProvider } from 'tabby-settings'

import { PluginManagerService } from './services/pluginManager.service'
import { PluginsSettingsTabProvider } from './settings'

export default definePlugin({
    id: 'tabby-plugin-manager',
    imports: [corePlugin, settingsPlugin],
    providers: [
        { provide: SettingsTabProvider, useClass: PluginsSettingsTabProvider, multi: true },
    ],
})

export { PluginManagerService }
export { PluginsSettingsTab } from './components/pluginsSettingsTab.component'
