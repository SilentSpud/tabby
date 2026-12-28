import { ReplaySubject, filter, firstValueFrom, timeout } from 'rxjs'
import { Injectable } from '../di'
import { BaseTabComponent } from '../components/baseTab.component'
import { HostWindowService } from '../api/hostWindow'
import type { IncomingTabTransfer, TabTransfer, TabTransferResult, TabTransferTarget } from '../api/tabTransfer'
import { NotificationsService } from './notifications.service'
import { TranslateService, _ } from '../ui/i18n'
import { AppService } from './app.service'
import { TabRecoveryService } from './tabRecovery.service'
import { Logger, LogService } from './log.service'

/** After this long without an answer the move is called off, unless the target has the tab already */
const RESULT_TIMEOUT = 20000

/**
 * Moves tabs between windows, both ways: sends this window's tabs and opens the ones other
 * windows send (docs/tabs-across-windows.md)
 */
@Injectable({ providedIn: 'root' })
export class TabTransferService {
    private logger: Logger
    private moving = new Set<BaseTabComponent>()
    private receiving = false
    private receiveAgain = false

    constructor (
        private app: AppService,
        private hostWindow: HostWindowService,
        private tabRecovery: TabRecoveryService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        log: LogService,
    ) {
        this.logger = log.create('tabTransfer')
        if (this.supported) {
            hostWindow.incomingTabs$.subscribe(() => void this.receive())
            app.ready$.subscribe(() => void this.receive())
        }
    }

    /** Whether tabs can move between windows here. */
    get supported (): boolean {
        return this.hostWindow.supportsTabTransfer
    }

    /** The other windows a tab can move to. */
    getTargets (): Promise<TabTransferTarget[]> {
        return this.hostWindow.getTabTransferTargets()
    }

    /** A tab dropped outside the window: into the window under the cursor, else a new one */
    async moveToWindowAtCursor (tab: BaseTabComponent): Promise<boolean> {
        const target = await this.hostWindow.findWindowAtCursor()
        if (!target && this.app.tabs.length === 1) {
            // A new window with this window's only tab would just be this window again
            return false
        }
        return this.moveTab(tab, target)
    }

    /** Moves a top-level tab to window `target`, or to a new window when null */
    async moveTab (tab: BaseTabComponent, target: string|null): Promise<boolean> {
        if (!this.supported || this.moving.has(tab) || !this.app.tabs.includes(tab)) {
            return false
        }
        this.moving.add(tab)
        try {
            return await this.send(tab, target)
        } finally {
            this.moving.delete(tab)
        }
    }

    private async send (tab: BaseTabComponent, target: string|null): Promise<boolean> {
        // Terminals serialize from their view, which only exists once shown
        this.app.selectTab(tab)
        let transfer: TabTransfer|null
        try {
            transfer = await tab.prepareTransfer()
        } catch (error) {
            this.logger.warn('Tab cannot move:', error)
            this.refuse(error?.message)
            return false
        }
        if (!transfer) {
            this.refuse()
            return false
        }

        let result: TabTransferResult
        try {
            result = await this.deliver(target, this.tabRecovery.decorateToken(tab, transfer.token))
        } catch (error) {
            result = { id: -1, ok: false, error: error?.message ?? String(error) }
        }
        if (!result.ok) {
            this.logger.warn('Tab transfer failed:', result.error)
            await transfer.cancel().catch(error => this.logger.error('Could not resume the tab:', error))
            this.notifications.error(this.translate.instant(_('Could not move the tab to the other window')), result.error)
            return false
        }
        await transfer.commit()
        tab.destroy()
        return true
    }

    private async deliver (target: string|null, token: TabTransfer['token']): Promise<TabTransferResult> {
        // The result can come back before sendTab() resolves
        const results = new ReplaySubject<TabTransferResult>()
        const subscription = this.hostWindow.tabTransferResult$.subscribe(results)
        try {
            const id = await this.hostWindow.sendTab(target, token)
            const ours = results.pipe(filter(r => r.id === id))
            const result = await firstValueFrom(ours.pipe(timeout(RESULT_TIMEOUT))).catch(() => null)
            if (result) {
                return result
            }
            if (await this.hostWindow.cancelTabTransfer(id)) {
                return { id, ok: false, error: this.translate.instant(_('The other window did not respond')) }
            }
            // Taken already: the stream may be attaching there, so wait for the outcome
            return await firstValueFrom(ours)
        } finally {
            subscription.unsubscribe()
        }
    }

    private refuse (reason?: string): void {
        this.notifications.info(
            this.translate.instant(_('This tab cannot be moved to another window')),
            reason,
        )
    }

    private async receive (): Promise<void> {
        if (this.receiving) {
            this.receiveAgain = true
            return
        }
        this.receiving = true
        try {
            do {
                this.receiveAgain = false
                for (const incoming of await this.hostWindow.takeIncomingTabs()) {
                    await this.open(incoming)
                }
            } while (this.receiveAgain)
        } catch (error) {
            this.logger.error('Could not take incoming tabs:', error)
        } finally {
            this.receiving = false
        }
    }

    private async open (incoming: IncomingTabTransfer): Promise<void> {
        try {
            const params = await this.tabRecovery.recoverTab(incoming.token)
            if (!params) {
                throw new Error(this.translate.instant(_('This kind of tab cannot be opened here')))
            }
            this.app.openNewTabRaw(params)
            this.hostWindow.bringToFront()
            await this.hostWindow.finishTabTransfer(incoming.id, true)
        } catch (error) {
            this.logger.error('Could not open a tab from another window:', error)
            await this.hostWindow.finishTabTransfer(incoming.id, false, error?.message ?? String(error))
        }
    }
}
