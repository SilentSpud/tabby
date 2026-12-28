import colors from 'ansi-colors'
import { _, Injectable, Injector, GetRecoveryTokenOptions, ProfilesService, RecoveryToken, TabCloseContext, TabCloseResult } from 'tabby-core'
import { take } from 'rxjs'

import { ConnectableTerminalProfile } from './interfaces'
import { BaseTerminalTabComponent } from './baseTerminalTab.component'
import { BaseSession } from '../session'


/**
 * A class to base your custom connectable terminal tabs on
 */
@Injectable()
export abstract class ConnectableTerminalTabComponent<P extends ConnectableTerminalProfile> extends BaseTerminalTabComponent<P> {

    protected reconnectOffered = false
    protected isDisconnectedByHand = false

    constructor (injector: Injector) {
        super(injector)
    }

    onInit (): void {
        this.logger = this.log.create(`${this.profile.type}Tab`)

        super.onInit()
    }

    protected onFrontendReady (): void {
        this.initializeSession().then(() => {
            this.clearServiceMessagesOnConnect()
        })
        super.onFrontendReady()
    }

    /**
    * Initialize Connectable Session.
    * Set reconnectOffered to false
    */
    async initializeSession (): Promise<void> {
        this.reconnectOffered = false
        this.isDisconnectedByHand = false
    }

    /**
     * Sets `session` and starts it under the "Connecting" spinner; false when it failed.
     * The session reports a failure in its own service messages, so this writes nothing.
     */
    protected async connectSession (session: BaseSession): Promise<boolean> {
        this.setSession(session)
        this.startSpinner(this.translate.instant(_('Connecting')))
        try {
            await session.start(undefined)
            return true
        } catch (error) {
            this.logger.warn('Session failed to start:', error)
            return false
        } finally {
            this.stopSpinner()
        }
    }

    /** Ends the output of a session that went away: ` BADGE  target: session closed` */
    protected writeSessionClosed (badge: string, target?: string): void {
        const prefix = target ? `${target}: ` : ''
        this.write(`\r\n${colors.black.bgWhite(` ${badge} `)} ${prefix}${this.translate.instant(_('session closed'))}\r\n`)
    }

    /**
    * Method called when session is destroyed. Handle the tab behavior on session end for connectable tab
    */
    protected onSessionDestroyed (): void {
        super.onSessionDestroyed()

        if (this.frontend) {
            this.frontend.resetTerminalModes()
            if (this.profile.behaviorOnSessionEnd === 'reconnect' && !this.isDisconnectedByHand) {
                this.reconnect()
            } else if (this.profile.behaviorOnSessionEnd === 'keep' || !this.shouldTabBeDestroyedOnSessionClose()) {
                this.offerReconnection()
            }
        }
    }

    /**
    * Offering reconnection to the user if it hasn't been done yet.
    * Set reconnectOffered to true
    */
    offerReconnection (): void {
        if (!this.reconnectOffered) {
            this.reconnectOffered = true
            this.write(this.translate.instant(_('Press any key to reconnect')) + '\r\n')
            this.input$.pipe(take(1)).subscribe(() => {
                if (!this.session?.open && this.reconnectOffered) {
                    this.reconnect()
                }
            })
        }
    }

    /**
     * Return true if tab should be destroyed on session closed.
     */
    protected shouldTabBeDestroyedOnSessionClose (): boolean {
        if (this.isDisconnectedByHand) {
            return false
        }
        return super.shouldTabBeDestroyedOnSessionClose()
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken> {
        return {
            type: `app:${this.profile.type}-tab`,
            profile: this.profile,
            savedState: options?.includeState && options.includeHistory !== false && this.frontend?.saveState(),
        }
    }

    /** Asks before dropping the connection; inside a window or split close, also offers "Disconnect all" */
    protected async confirmDisconnect (context?: TabCloseContext): Promise<TabCloseResult> {
        // The user chose "Disconnect all" on another tab of this close
        if (context?.disconnectAll) {
            return 'confirmed'
        }
        const buttons = [this.translate.instant(_('Disconnect'))]
        if (context) {
            buttons.push(this.translate.instant(_('Disconnect all')))
        }
        buttons.push(this.translate.instant(_('Do not close')))
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Disconnect from {host}?'), this.profile.options),
            buttons,
            defaultId: 0,
            cancelId: buttons.length - 1,
        })
        if (context && response === 1) {
            context.disconnectAll = true
            return 'confirmed'
        }
        return response === 0 && 'confirmed'
    }

    /** Ends the session at the user's request: the tab stays open and neither reconnects nor closes by itself. */
    async disconnect (): Promise<void> {
        this.isDisconnectedByHand = true
        await this.session?.destroy()
    }

    /** Destroys any current session, reloads the profile's settings and runs {@link initializeSession} again. */
    async reconnect (): Promise<void> {
        this.session?.destroy()
        this.frontend?.resetTerminalModes()
        this.profile = this.injector.get(ProfilesService).refreshConfigProxyForProfile(this.profile)
        await this.initializeSession()
        this.clearServiceMessagesOnConnect()
        this.session?.releaseInitialDataBuffer()
    }

    private clearServiceMessagesOnConnect (): void {
        if (this.profile.clearServiceMessagesOnConnect && this.session?.open) {
            this.frontend?.clear()
        }
    }

}
