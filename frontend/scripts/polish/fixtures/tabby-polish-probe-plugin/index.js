// A third-party plugin as the Solid build loads them: an ESM module whose default export is
// definePlugin(), importing the host's singletons through the import map.
import { definePlugin, ConfigProvider, CommandProvider, CommandLocation } from 'tabby-core'
import { createSignal } from 'solid-js'

class ProbeConfig extends ConfigProvider {
    defaults = { polishProbePlugin: { greeting: 'hello from a plugin' } }
}

class ProbeCommands extends CommandProvider {
    async provide () {
        return [{
            id: 'polish-probe:hello',
            label: 'Polish probe plugin',
            locations: [CommandLocation.RightToolbar],
            icon: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>',
            run: async () => { globalThis.__polishProbePluginRan = true },
        }]
    }
}

const [loaded, setLoaded] = createSignal(false)

export default definePlugin({
    id: 'tabby-polish-probe-plugin',
    providers: [
        { provide: ConfigProvider, useClass: ProbeConfig, multi: true },
        { provide: CommandProvider, useClass: ProbeCommands, multi: true },
    ],
    bootstrap () {
        // Uses the host's solid-js (import map); a second copy would not share the owner tree
        setLoaded(true)
        globalThis.__polishProbePlugin = typeof loaded === 'function' ? 'loaded' : 'no solid-js'
    },
})
