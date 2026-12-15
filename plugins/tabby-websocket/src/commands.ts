import { Injectable, CommandProvider, Command, CommandContext, TranslateService } from 'tabby-core'

import { WebSocketTabComponent } from './components/webSocketTab.component'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class WebSocketCommandProvider extends CommandProvider {
    constructor (private translate: TranslateService) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const tab = context.tab
        if (!(tab instanceof WebSocketTabComponent)) {
            return []
        }
        return [{
            id: 'websocket:restart-session',
            label: this.translate.instant('Restart current WebSocket session'),
            locations: [],
            hotkey: 'restart-websocket-session',
            run: async () => tab.reconnect(),
        }]
    }
}
