import corePlugin, { _, definePlugin, ConfigProvider, ProfileProvider } from 'tabby-core'
import terminalPlugin, { connectionTabProviders } from 'tabby-terminal'

import { WebSocketConfigProvider } from './config'
import { WebSocketProfilesService } from './profiles'
import { WebSocketTabComponent } from './components/webSocketTab.component'

/** @hidden */
export default definePlugin({
    id: 'tabby-websocket',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: WebSocketConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: WebSocketProfilesService, multi: true },
        ...connectionTabProviders({ type: 'websocket', tab: WebSocketTabComponent, restartLabel: _('Restart current WebSocket session') }),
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
