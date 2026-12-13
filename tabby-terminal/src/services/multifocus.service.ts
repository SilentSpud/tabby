import { Injectable, SplitTabComponent, TranslateService, AppService } from 'tabby-core'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { Subscription } from 'rxjs'

@Injectable({ providedIn: 'root' })
export class MultifocusService {
    private currentTab: BaseTerminalTabComponent<any>|null = null
    private inputTargets: BaseTerminalTabComponent<any>[] = []
    private sourceDestroyed: Subscription|null = null
    private warningElement: HTMLElement

    constructor (
        private app: AppService,
        translate: TranslateService,
    ) {
        this.warningElement = document.createElement('div')
        this.warningElement.className = 'broadcast-status-warning'
        this.warningElement.innerText = translate.instant('Broadcast mode. Click anywhere to cancel.')
        this.warningElement.style.display = 'none'
        document.body.appendChild(this.warningElement)
    }

    start (currentTab: BaseTerminalTabComponent<any>, tabs: BaseTerminalTabComponent<any>[]): void {
        if (this.currentTab) {
            return
        }

        if (currentTab.parent instanceof SplitTabComponent) {
            const parent = currentTab.parent
            parent._allFocusMode = true
            parent.layout()
        }

        this.currentTab = currentTab
        this.inputTargets = [...new Set([currentTab, ...tabs])]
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
     * @param blurredTab The tab whose blur caused this; focusing the source blurs the other split panes,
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
            this.currentTab.parent.layout()
        }
        this.currentTab = null
        this.inputTargets = []
    }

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

        this.warningElement.style.display = 'block'
        document.querySelector('app-root')!['style'].border = '5px solid red'
    }

    focusAllPanes (): void {
        const currentTab = this.app.activeTab
        if (!currentTab || !(currentTab instanceof SplitTabComponent)) {
            return
        }

        const pane = currentTab.getFocusedTab()
        if (!pane || !(pane instanceof BaseTerminalTabComponent)) {
            return
        }
        const tabs = currentTab.getAllTabs().filter(t => t instanceof BaseTerminalTabComponent)
        this.start(pane, tabs as any)
    }
}
