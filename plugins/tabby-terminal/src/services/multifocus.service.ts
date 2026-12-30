import { Injectable, SplitTabComponent, TranslateService, AppService } from 'tabby-core'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { Subscription } from 'rxjs'

/** Broadcast mode: input typed into one terminal, the source, also goes to the other targets. */
@Injectable({ providedIn: 'root' })
export class MultifocusService {
    private currentTab: BaseTerminalTabComponent<any>|null = null
    private inputTargets: BaseTerminalTabComponent<any>[] = []
    private sourceDestroyed: Subscription|null = null
    private warningElement: HTMLElement

    constructor (
        private app: AppService,
        private translate: TranslateService,
    ) {
        this.warningElement = document.createElement('div')
        this.warningElement.className = 'broadcast-status-warning'
        this.warningElement.style.display = 'none'
        document.body.appendChild(this.warningElement)
    }

    /** Starts broadcasting from `currentTab` to it and `tabs`. Does nothing while a broadcast is running. */
    start (currentTab: BaseTerminalTabComponent<any>, tabs: BaseTerminalTabComponent<any>[]): void {
        if (this.currentTab) {
            return
        }

        this.currentTab = currentTab
        this.inputTargets = [...new Set([currentTab, ...tabs])]
        if (currentTab.parent instanceof SplitTabComponent) {
            const parent = currentTab.parent
            parent._allFocusMode = true
            const panes = parent.getAllTabs()
            parent._broadcastPanes = panes.every(p => this.inputTargets.includes(p as any)) ? null : this.inputTargets
            parent.layout()
        }
        // Closing the source completes blurred$ without emitting it, which would leave it the source for good
        this.sourceDestroyed = currentTab.destroyed$.subscribe(() => {
            if (this.currentTab === currentTab) {
                this.cancel()
            }
        })
    }

    /** The tabs that input typed into `tab` goes to: every broadcast target if `tab` is the source, else only `tab` */
    getInputTargets (tab: BaseTerminalTabComponent<any>): BaseTerminalTabComponent<any>[] {
        return this.currentTab === tab ? this.inputTargets : [tab]
    }

    /**
     * Ends the broadcast.
     * @param blurredTab - The tab whose blur caused this; focusing the source blurs the other split panes,
     * so only the source's own blur cancels
     */
    cancel (blurredTab?: BaseTerminalTabComponent<any>): void {
        if (blurredTab && blurredTab !== this.currentTab) {
            return
        }
        this.warningElement.style.display = 'none'
        document.querySelector<HTMLElement>('app-root')?.style.setProperty('border', 'none')

        if (!this.currentTab) {
            return
        }
        this.sourceDestroyed?.unsubscribe()
        this.sourceDestroyed = null
        if (this.currentTab.parent instanceof SplitTabComponent) {
            this.currentTab.parent._allFocusMode = false
            this.currentTab.parent._broadcastPanes = null
            this.currentTab.parent.layout()
        }
        this.currentTab = null
        this.inputTargets = []
    }

    /** Broadcasts from the focused terminal to every terminal in every tab. */
    focusAllTabs (): void {
        let currentTab = this.app.activeTab
        if (currentTab && currentTab instanceof SplitTabComponent) {
            currentTab = currentTab.getFocusedTab()
        }
        if (!currentTab || !(currentTab instanceof BaseTerminalTabComponent)) {
            return
        }
        const tabs = this.app.tabs
            .map((t => {
                if (t instanceof BaseTerminalTabComponent) {
                    return [t]
                } else if (t instanceof SplitTabComponent) {
                    return t.getAllTabs()
                        .filter(x => x instanceof BaseTerminalTabComponent)
                } else {
                    return []
                }
            }) as (_) => BaseTerminalTabComponent<any>[])
            .flat()
        this.start(currentTab, tabs)

        this.showWarning(this.translate.instant('Broadcast mode. Click anywhere to cancel.'))
        document.querySelector('app-root')!['style'].border = '5px solid red'
    }

    /** Broadcasts within the active split tab: to the marked panes, or to all terminal panes when none are marked. */
    focusAllPanes (): void {
        const currentTab = this.app.activeTab
        if (!currentTab || !(currentTab instanceof SplitTabComponent)) {
            return
        }

        const focused = currentTab.getFocusedTab()
        if (!focused || !(focused instanceof BaseTerminalTabComponent)) {
            return
        }
        let pane: BaseTerminalTabComponent<any> = focused
        const all = currentTab.getAllTabs().filter(t => t instanceof BaseTerminalTabComponent) as BaseTerminalTabComponent<any>[]
        const marked = currentTab.getBroadcastMarks().filter(t => t instanceof BaseTerminalTabComponent) as BaseTerminalTabComponent<any>[]
        if (!marked.length) {
            this.start(pane, all)
            return
        }
        // The source always gets its own input, so an unmarked source would widen the group
        if (!marked.includes(pane)) {
            pane = marked[0]
            currentTab.focus(pane)
        }
        this.start(pane, marked)
        // A forgotten mark would otherwise send a command to fewer panes than meant
        this.showWarning(this.translate.instant('Broadcast to {count} of {total} panes. Click anywhere to cancel.', {
            count: marked.length,
            total: all.length,
        }))
    }

    private showWarning (text: string): void {
        this.warningElement.innerText = text
        this.warningElement.style.display = 'block'
    }
}
