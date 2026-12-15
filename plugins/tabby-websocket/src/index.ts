import corePlugin, { definePlugin, ConfigProvider, TabRecoveryProvider, HotkeyProvider, ProfileProvider, CommandProvider } from 'tabby-core'
import terminalPlugin from 'tabby-terminal'

import { WebSocketConfigProvider } from './config'
import { RecoveryProvider } from './recoveryProvider'
import { WebSocketHotkeyProvider } from './hotkeys'
import { WebSocketCommandProvider } from './commands'
import { WebSocketProfilesService } from './profiles'
import { WebSocketTabComponent } from './components/webSocketTab.component'

/** @hidden */
export default definePlugin({
    id: 'tabby-websocket',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: WebSocketConfigProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: WebSocketHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: WebSocketCommandProvider, multi: true },
        { provide: ProfileProvider, useExisting: WebSocketProfilesService, multi: true },
    ],
})

export { WebSocketTabComponent }
export { WebSocketProfilesService }
export { WebSocketSession } from './session'
export { WebSocketCredentialService } from './credentials'
export { buildConnection } from './api'
export type { WebSocketProfile, WebSocketProfileOptions, WebSocketAuthPlacement } from './api'
export { createProtocol, RawProtocol, TtydProtocol, KubernetesProtocol } from './protocols'
export type { WebSocketProtocol, WebSocketProtocolMode, WebSocketInputFrames, Incoming, Outgoing } from './protocols'
export { validateWebSocketUrl } from './url'
export { WebSocketProfileSettings } from './components/webSocketProfileSettings.component'
