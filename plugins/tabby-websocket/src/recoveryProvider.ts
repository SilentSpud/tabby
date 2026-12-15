import { Injectable, Injector, TabRecoveryProvider, NewTabParameters, RecoveryToken, ProfilesService } from 'tabby-core'

import { WebSocketTabComponent } from './components/webSocketTab.component'

/** @hidden */
@Injectable()
export class RecoveryProvider extends TabRecoveryProvider<WebSocketTabComponent> {
    constructor (private injector: Injector) { super() }

    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:websocket-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<WebSocketTabComponent>> {
        return {
            type: WebSocketTabComponent,
            inputs: {
                profile: this.injector.get(ProfilesService).getConfigProxyForProfile(recoveryToken.profile),
                savedState: recoveryToken.savedState,
            },
        }
    }
}
