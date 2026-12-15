import corePlugin, { _, definePlugin, ConfigProvider, ProfileProvider } from 'tabby-core'
import terminalPlugin, { connectionTabProviders } from 'tabby-terminal'

import { TelnetConfigProvider } from './config'
import { TelnetProfilesService } from './profiles'
import { TelnetTabComponent } from './components/telnetTab.component'

/** @hidden */
export default definePlugin({
    id: 'tabby-telnet',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: TelnetConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: TelnetProfilesService, multi: true },
        ...connectionTabProviders({ type: 'telnet', tab: TelnetTabComponent, restartLabel: _('Restart current Telnet session') }),
    ],
})

export { TelnetTabComponent }
export { TelnetProfilesService }
export { TelnetSession } from './session'
export type { TelnetProfile, TelnetProfileOptions } from './session'
export { TelnetProfileSettings } from './components/telnetProfileSettings.component'
