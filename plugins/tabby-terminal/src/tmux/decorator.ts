import { ConfigService, Injectable, Injector, inject } from 'tabby-core'
import { TerminalDecorator } from '../api/decorator'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { TmuxControlMiddleware } from './middleware'
import { TmuxGateway } from './gateway'
import { TmuxPaneTabComponent } from './paneTab'

/** Watches every terminal session for `tmux -CC` */
@Injectable()
export class TmuxDecorator extends TerminalDecorator {
    #injector = inject(Injector)
    #config = inject(ConfigService)

    attach (terminal: BaseTerminalTabComponent<any>): void {
        if (terminal instanceof TmuxPaneTabComponent) {
            return
        }
        this.attachToSession(terminal)
        this.subscribeUntilDetached(terminal, terminal.sessionChanged$.subscribe(() => {
            this.attachToSession(terminal)
        }))
    }

    private attachToSession (terminal: BaseTerminalTabComponent<any>) {
        const session = terminal.session
        if (!session) {
            return
        }
        const middleware = new TmuxControlMiddleware(() => this.#config.store.terminal.tmuxIntegration)
        middleware.started$.subscribe(() => {
            new TmuxGateway(this.#injector, terminal, middleware).start().catch(e => console.error('tmux control mode failed to start', e))
        })
        session.middleware.unshift(middleware)
    }
}
