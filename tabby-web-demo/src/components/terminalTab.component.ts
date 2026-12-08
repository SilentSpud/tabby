import { Injectable, Injector } from 'tabby-core'
import { BaseTerminalProfile, BaseTerminalTabComponent } from 'tabby-terminal'
import { Session } from '../session'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type DemoProfile = BaseTerminalProfile

/**
 * A terminal attached to the v86 demo VM. The view is BaseTerminalTabComponent's
 * (CONTRACTS 3.6: inherited `static view`).
 */
@Injectable()
export class DemoTerminalTabComponent extends BaseTerminalTabComponent<DemoProfile> {
    static hostTag = 'demoTerminalTab'
    session: Session|null = null

    // eslint-disable-next-line @typescript-eslint/no-useless-constructor
    constructor (
        injector: Injector,
    ) {
        super(injector)
    }

    ngOnInit (): void {
        this.logger = this.log.create('terminalTab')
        this.session = new Session(this.logger)
        super.ngOnInit()
    }

    protected onFrontendReady (): void {
        this.initializeSession()
        super.onFrontendReady()
    }

    initializeSession (): void {
        this.session!.start()
        this.attachSessionHandlers(true)
        this.recoveryStateChangedHint.next()
    }

    ngOnDestroy (): void {
        super.ngOnDestroy()
        this.session?.destroy()
    }
}
