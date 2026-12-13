import corePlugin, { definePlugin, ConfigProvider, TabRecoveryProvider, HotkeyProvider, ProfileProvider, CommandProvider } from 'tabby-core'
import terminalPlugin from 'tabby-terminal'

import { SerialConfigProvider } from './config'
import { RecoveryProvider } from './recoveryProvider'
import { SerialHotkeyProvider } from './hotkeys'
import { SerialCommandProvider } from './commands'
import { SerialProfilesService } from './profiles'
import { SerialTabComponent } from './components/serialTab.component'

/** @hidden */
export default definePlugin({
    id: 'tabby-serial',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: SerialConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: SerialProfilesService, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: SerialHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SerialCommandProvider, multi: true },
    ],
})

export { SerialTabComponent }
export { SerialProfilesService }
export { SerialService } from './services/serial.service'
export { SerialSession, BAUD_RATES } from './api'
export type { SerialProfile, SerialProfileOptions, SerialPortInfo } from './api'
export { SerialProfileSettings } from './components/serialProfileSettings.component'
