import colors from 'ansi-colors'
import { Injectable, Injector, TabCloseContext, TabCloseResult, TabView } from 'tabby-core'
import { ConnectableTerminalTabComponent } from 'tabby-terminal'
import { TelnetProfile, TelnetSession } from '../session'
import { TelnetTabView } from './telnetTab.view'

/**
 * A Telnet / raw socket terminal tab. View: [[TelnetTabView]].
 * @hidden
 */
@Injectable()
export class TelnetTabComponent extends ConnectableTerminalTabComponent<TelnetProfile> {
    static view: TabView = TelnetTabView as TabView
    static hostTag = 'telnet-tab'

    session: TelnetSession|null = null

    constructor (
        injector: Injector,
    ) {
        super(injector)
        this.enableToolbar = true
    }

    protected onSessionDestroyed (): void {
        if (this.frontend) {
            this.writeSessionClosed('TELNET', this.profile.options.host)
            super.onSessionDestroyed()
        }
    }

    async initializeSession (): Promise<void> {
        await super.initializeSession()

        await this.connectSession(new TelnetSession(this.injector, this.profile))
    }

    protected attachSessionHandlers (destroyOnSessionClose = false): void {
        const session = this.session!
        this.attachSessionHandler(session.serviceMessage$, msg => {
            this.write(`\r${colors.black.bgWhite(' Telnet ')} ${msg}\r\n`)
            session.resize(this.size.columns, this.size.rows)
        })
        super.attachSessionHandlers(destroyOnSessionClose)
    }

    async canClose (context?: TabCloseContext): Promise<TabCloseResult> {
        if (!this.session?.open || !this.config.store.appearance.confirmTabClose) {
            return true
        }
        return this.confirmDisconnect(context)
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.endsWith('close\r') ||
        this.recentInputs.endsWith('quit\r')
    }

}
