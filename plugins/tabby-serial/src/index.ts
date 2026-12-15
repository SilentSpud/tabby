import corePlugin, { _, definePlugin, ConfigProvider, ProfileProvider } from 'tabby-core'
import terminalPlugin, { connectionTabProviders } from 'tabby-terminal'

import { SerialConfigProvider } from './config'
import { SerialProfilesService } from './profiles'
import { SerialTabComponent } from './components/serialTab.component'

/** @hidden */
export default definePlugin({
    id: 'tabby-serial',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: SerialConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: SerialProfilesService, multi: true },
        ...connectionTabProviders({
            type: 'serial',
            tab: SerialTabComponent,
            restartLabel: _('Restart current serial session'),
            hotkeys: [{ id: 'serial', name: _('Show Serial connections') }],
        }),
    ],
})

export { SerialTabComponent }
export { SerialProfilesService }
export { SerialService } from './services/serial.service'
export { SerialSession, BAUD_RATES } from './api'
export type { SerialProfile, SerialProfileOptions, SerialPortInfo } from './api'
export { SerialProfileSettings } from './components/serialProfileSettings.component'
