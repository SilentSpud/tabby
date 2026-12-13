import corePlugin, { definePlugin, ConfigProvider, TabRecoveryProvider, HotkeyProvider, ProfileProvider, CommandProvider } from 'tabby-core'
import terminalPlugin from 'tabby-terminal'

import { TelnetConfigProvider } from './config'
import { RecoveryProvider } from './recoveryProvider'
import { TelnetHotkeyProvider } from './hotkeys'
import { TelnetCommandProvider } from './commands'
import { TelnetProfilesService } from './profiles'
import { TelnetTabComponent } from './components/telnetTab.component'

/** @hidden */
export default definePlugin({
    id: 'tabby-telnet',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: TelnetConfigProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: TelnetHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: TelnetCommandProvider, multi: true },
        { provide: ProfileProvider, useExisting: TelnetProfilesService, multi: true },
    ],
})

export { TelnetTabComponent }
export { TelnetProfilesService }
export { TelnetSession } from './session'
export type { TelnetProfile, TelnetProfileOptions } from './session'
export { TelnetProfileSettings } from './components/telnetProfileSettings.component'
