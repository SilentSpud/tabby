import { Injectable, Injector, LogService } from 'tabby-core'
import { BaseSession } from '../session'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import type { TmuxGateway } from './gateway'

/** A tmux pane: output comes from the gateway's `%output`, input and size go back to tmux */
export class TmuxPaneSession extends BaseSession {
    constructor (injector: Injector, private gateway: TmuxGateway, readonly paneId: number) {
        super(injector.get(LogService).create(`tmux-pane-${paneId}`))
    }

    async start (): Promise<void> {
        this.open = true
    }

    /** @hidden called by the gateway */
    feedOutput (data: Uint8Array): void {
        this.emitOutput(data)
    }

    resize (columns: number, rows: number): void {
        this.gateway.paneResized(this.paneId, columns, rows)
    }

    write (data: Uint8Array): void {
        this.gateway.sendKeys(this.paneId, data)
    }

    kill (): void {
        this.open = false
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill()
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }
}

/** @hidden */
@Injectable()
export class TmuxPaneTabComponent extends BaseTerminalTabComponent<any> {
    static hostTag = 'tmux-pane-tab'

    session: TmuxPaneSession|null = null
    /** Inputs */
    gateway: TmuxGateway
    paneId: number

    constructor (injector: Injector) {
        super(injector)
    }

    ngOnInit (): void {
        this.logger = this.log.create(`tmux-pane-${this.paneId}`)
        const session = new TmuxPaneSession(this.injector, this.gateway, this.paneId)
        session.start()
        this.setSession(session)
        super.ngOnInit()
    }

    /** Fills the screen with a pane's captured content and moves the cursor */
    writeInitialContent (lines: string[], cursorX: number, cursorY: number): void {
        this.session?.feedOutput(new TextEncoder().encode(
            '\x1b[H\x1b[2J' + lines.join('\x1b[0m\r\n') + `\x1b[0m\x1b[${cursorY + 1};${cursorX + 1}H`,
        ))
    }

    ngOnDestroy (): void {
        super.ngOnDestroy()
        this.session?.destroy()
    }
}
