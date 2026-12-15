import colors from 'ansi-colors'
import { _, Injectable, Injector, TabCloseContext, TabCloseResult, TabView } from 'tabby-core'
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
            this.write('\r\n' + colors.black.bgWhite(' WS ') + ` ${describeWebSocketUrl(this.profile.options.url)}: ${this.translate.instant('session closed')}\r\n`)
            super.onSessionDestroyed()
        }
    }

    async initializeSession (): Promise<void> {
        await super.initializeSession()

        const session = new WebSocketSession(this.injector, this.profile)
        this.setSession(session)
        if (this.size) {
            session.resize(this.size.columns, this.size.rows)
        }

        this.startSpinner(this.translate.instant(_('Connecting')))
        this.attachSessionHandler(session.serviceMessage$, msg => {
            this.write(`\r${colors.black.bgWhite(' WS ')} ${msg}\r\n`)
        })
        try {
            await session.start()
        } catch {
            // The session has already said why
        } finally {
            this.stopSpinner()
        }
    }

    async canClose (context?: TabCloseContext): Promise<TabCloseResult> {
        if (!this.session?.open) {
            return true
        }
        return this.confirmDisconnect(context)
    }
}
