import colors from 'ansi-colors'
import { Injectable, Injector, TabCloseContext, TabCloseResult, TabView } from 'tabby-core'
import { ConnectableTerminalTabComponent } from 'tabby-terminal'
import { WebSocketProfile } from '../api'
import { WebSocketSession } from '../session'
import { describeWebSocketUrl } from '../url'
import { WebSocketTabView } from './webSocketTab.view'

/**
 * A WebSocket terminal tab. View: [[WebSocketTabView]].
 * @hidden
 */
@Injectable()
export class WebSocketTabComponent extends ConnectableTerminalTabComponent<WebSocketProfile> {
    static view: TabView = WebSocketTabView as TabView
    static hostTag = 'websocket-tab'

    session: WebSocketSession|null = null

    constructor (
        injector: Injector,
    ) {
        super(injector)
        this.enableToolbar = true
    }

    protected onSessionDestroyed (): void {
        if (this.frontend) {
            this.writeSessionClosed('WS', describeWebSocketUrl(this.profile.options.url))
            super.onSessionDestroyed()
        }
    }

    async initializeSession (): Promise<void> {
        await super.initializeSession()

        const session = new WebSocketSession(this.injector, this.profile)
        // The handshake carries the initial size
        if (this.size) {
            session.resize(this.size.columns, this.size.rows)
        }
        await this.connectSession(session)
    }

    protected attachSessionHandlers (destroyOnSessionClose = false): void {
        this.attachSessionHandler(this.session!.serviceMessage$, msg => {
            this.write(`\r${colors.black.bgWhite(' WS ')} ${msg}\r\n`)
        })
        super.attachSessionHandlers(destroyOnSessionClose)
    }

    async canClose (context?: TabCloseContext): Promise<TabCloseResult> {
        if (!this.session?.open || !this.config.store.appearance.confirmTabClose) {
            return true
        }
        return this.confirmDisconnect(context)
    }
}
