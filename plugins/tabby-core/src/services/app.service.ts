import { Injectable, Inject } from '../di'
import { Observable, Subject, BehaviorSubject, AsyncSubject, takeUntil, debounceTime, lastValueFrom } from 'rxjs'

import { BaseTabComponent } from '../components/baseTab.component'
import { SplitTabComponent } from '../components/splitTab.component'
import { RenameTabModal } from '../components/renameTabModal.component.tsx'
import { ModalService } from '../ui/modal'
import { Version } from '../reactive'
import { SelectorOption } from '../api/selector'
import { RecoveryToken } from '../api/tabRecovery'
import { BOOTSTRAP_DATA } from '../api/mainProcess'
import type { BootstrapData } from '../api/mainProcess'
import { HostWindowService } from '../api/hostWindow'
import { HostAppService, Platform } from '../api/hostApp'
import { PlatformService } from '../api/platform'
import { TranslateService, _ } from '../ui/i18n'
import { canCloseTabs, TabCloseContext } from '../tabClose'

import { ConfigService } from './config.service'
import { TabRecoveryService } from './tabRecovery.service'
import { TabsService, NewTabParameters } from './tabs.service'
import { SelectorService } from './selector.service'

class CompletionObserver {
    get done$ (): Observable<void> { return this.done }
    get destroyed$ (): Observable<void> { return this.destroyed }
    private done = new AsyncSubject<void>()
    private destroyed = new AsyncSubject<void>()
    private interval: number

    constructor (private tab: BaseTabComponent) {
        this.interval = setInterval(() => this.tick(), 1000) as any
        this.tab.destroyed$.pipe(takeUntil(this.destroyed$)).subscribe(() => this.stop())
    }

    async tick () {
        if (!await this.tab.getCurrentProcess()) {
            this.done.next()
            this.stop()
        }
    }

    stop () {
        clearInterval(this.interval)
        this.destroyed.next()
        this.destroyed.complete()
        this.done.complete()
    }
}

/**
 * The window's top-level tabs. `tabs` and `activeTab` are reactive in Solid
 * computations; `tabs` is replaced (never mutated in place) on every change,
 * so `<For each={app.tabs}>` sees a new array.
 */
@Injectable({ providedIn: 'root' })
export class AppService {
    /** The top-level tabs in tab bar order. */
    get tabs (): BaseTabComponent[] {
        this.version.track()
        return this._tabs
    }

    set tabs (value: BaseTabComponent[]) {
        this._tabs = value
        this.version.bump()
    }

    /** The selected tab, or null when there is none. */
    get activeTab (): BaseTabComponent|null {
        this.version.track()
        return this._activeTab ?? null
    }

    /** Tabs ordered by last use, most-recent first */
    get mruTabs (): BaseTabComponent[] { return this._mruTabs }

    private _tabs: BaseTabComponent[] = []
    private version = new Version('app.tabs')

    private lastTabIndex = 0
    private _activeTab: BaseTabComponent | null = null
    private closedTabsStack: RecoveryToken[] = []

    /** MRU list – most-recently-used tab is at index 0 */
    private _mruTabs: BaseTabComponent[] = []
    /** Index into _mruTabs that the user is currently browsing (0 = "selected before traversal started") */
    private mruTraversalIndex = 0
    /** True while the user is holding a modifier and cycling through the MRU list */
    private mruTraversing = false
    /** Set to true inside nextMRUTab/previousMRUTab so selectTab() skips the MRU update */
    private skipMRUUpdate = false

    private activeTabChange = new Subject<BaseTabComponent|null>()
    private tabsChanged = new Subject<void>()
    private tabOpened = new Subject<BaseTabComponent>()
    private tabRemoved = new Subject<BaseTabComponent>()
    private tabClosed = new Subject<BaseTabComponent>()
    private tabDragActive = new BehaviorSubject<BaseTabComponent|null>(null)
    private ready = new AsyncSubject<void>()
    private tabsRecovered = new AsyncSubject<void>()
    private recoveryStateChangedHint = new Subject<void>()

    private closeConfirmationOpen = false
    /** Tabs being closed, including those waiting for the user to confirm it */
    private closingTabs = new Set<BaseTabComponent>()

    private completionObservers = new Map<BaseTabComponent, CompletionObserver>()

    /** Emits the newly selected tab, or null. */
    get activeTabChange$ (): Observable<BaseTabComponent|null> { return this.activeTabChange }
    /** Emits each tab added to the window. */
    get tabOpened$ (): Observable<BaseTabComponent> { return this.tabOpened }
    /** Emits when tabs are added, removed, reordered or renamed, or split panes change. */
    get tabsChanged$ (): Observable<void> { return this.tabsChanged }
    /** Emits a tab that left the tab bar: destroyed, or moved into a split. */
    get tabRemoved$ (): Observable<BaseTabComponent> { return this.tabRemoved }
    /** Emits a top-level tab that was destroyed. */
    get tabClosed$ (): Observable<BaseTabComponent> { return this.tabClosed }
    /** Emits the tab being dragged, and null when the drag ends. */
    get tabDragActive$ (): Observable<BaseTabComponent|null> { return this.tabDragActive }

    /** Fires once when the app is ready */
    get ready$ (): Observable<void> { return this.ready }

    /** Fires once in the main window, after the tabs of the last session were reopened (or not, when that is off) */
    get tabsRecovered$ (): Observable<void> { return this.tabsRecovered }

    /** @hidden */
    private constructor (
        private config: ConfigService,
        private hostApp: HostAppService,
        private hostWindow: HostWindowService,
        private tabRecovery: TabRecoveryService,
        private tabsService: TabsService,
        private selector: SelectorService,
        private modals: ModalService,
        private platform: PlatformService,
        private translate: TranslateService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
    ) {
        this.tabsChanged$.subscribe(() => {
            this.version.bump()
            this.recoveryStateChangedHint.next()
        })
        this.activeTabChange$.subscribe(() => this.version.bump())

        setInterval(() => {
            this.recoveryStateChangedHint.next()
        }, 30000)

        this.recoveryStateChangedHint.pipe(debounceTime(1000)).subscribe(() => {
            this.tabRecovery.saveTabs(this.tabs)
        })

        lastValueFrom(config.ready$).then(async () => {
            if (this.bootstrapData.isMainWindow) {
                if (config.store.recoverTabs) {
                    const tabs = await this.tabRecovery.recoverTabs()
                    for (const tab of tabs) {
                        this.openNewTabRaw(tab)
                    }
                }
                /** Continue to store the tabs even if the setting is currently off */
                this.tabRecovery.enabled = true
                this.tabsRecovered.next()
                this.tabsRecovered.complete()
            }
        })

        this.tabClosed$.subscribe(async () => {
            if (!this.tabs.length && this.config.store.appearance.lastTabClosesWindow) {
                try {
                    await this.tabRecovery.saveTabs(this.tabs)
                } catch (error) {
                    console.warn('Could not save the recovery state before closing the window:', error)
                }
                this.hostWindow.close()
            }
        })

        hostWindow.windowFocused$.subscribe(() => this._activeTab?.emitFocused())
    }

    /** Adds an already created tab at `index` (at the end by default) without wrapping it, and selects it. */
    addTabRaw (tab: BaseTabComponent, index: number|null = null): void {
        const tabs = [...this._tabs]
        if (index !== null) {
            tabs.splice(index, 0, tab)
        } else {
            tabs.push(tab)
        }
        this.tabs = tabs

        this.selectTab(tab)
        this.tabsChanged.next()
        this.tabOpened.next(tab)

        if (this.bootstrapData.isMainWindow) {
            tab.recoveryStateChangedHint$.subscribe(() => {
                this.recoveryStateChangedHint.next()
            })
        }

        tab.titleChange$.subscribe(title => {
            if (tab === this._activeTab) {
                this.hostWindow.setTitle(title)
            }
        })

        tab.destroyed$.subscribe(() => {
            this.removeTab(tab)
            this.tabRemoved.next(tab)
            this.tabClosed.next(tab)
        })

        if (tab instanceof SplitTabComponent) {
            tab.tabAdded$.subscribe(() => this.emitTabsChanged())
            tab.tabRemoved$.subscribe(() => this.emitTabsChanged())
            tab.tabAdopted$.subscribe(t => {
                this.removeTab(t)
                this.tabRemoved.next(t)
            })
        }
    }

    /** Takes a tab off the tab bar without destroying it. */
    removeTab (tab: BaseTabComponent): void {
        const newIndex = Math.min(this.tabs.length - 2, this.tabs.indexOf(tab))
        this.tabs = this.tabs.filter((x) => x !== tab)
        this._mruTabs = this._mruTabs.filter(t => t !== tab)
        if (this.mruTraversalIndex >= this._mruTabs.length) {
            this.mruTraversalIndex = Math.max(0, this._mruTabs.length - 1)
        }
        if (tab === this._activeTab) {
            this.selectTab(this.tabs[newIndex])
        }
        this.tabsChanged.next()
    }

    /**
     * Adds a new tab **without** wrapping it in a SplitTabComponent
     * @param params - The tab's class, and the properties to assign on the new instance
     */
    openNewTabRaw <T extends BaseTabComponent> (params: NewTabParameters<T>): T {
        const tab = this.tabsService.create(params)
        this.addTabRaw(tab)
        return tab
    }

    /**
     * Adds a new tab while wrapping it in a SplitTabComponent
     * @param params - The tab's class, and the properties to assign on the new instance
     */
    openNewTab <T extends BaseTabComponent> (params: NewTabParameters<T>): T {
        if (params.type as any === SplitTabComponent) {
            return this.openNewTabRaw(params)
        }
        const tab = this.tabsService.create(params)
        this.wrapAndAddTab(tab)
        return tab
    }

    /**
     * Adds an existing tab while wrapping it in a SplitTabComponent
     */
    wrapAndAddTab (tab: BaseTabComponent): SplitTabComponent {
        const splitTab = this.tabsService.create({ type: SplitTabComponent })
        splitTab.addTab(tab, null, 'r')
        this.addTabRaw(splitTab)
        return splitTab
    }

    /** Recreates the most recently closed tab next to the active one; null if there is nothing to reopen. */
    async reopenLastTab (): Promise<BaseTabComponent|null> {
        const token = this.closedTabsStack.pop()
        if (token) {
            const recoveredTab = await this.tabRecovery.recoverTab(token)
            if (recoveredTab) {
                const tab = this.tabsService.create(recoveredTab)
                if (this.activeTab) {
                    this.addTabRaw(tab, this.tabs.indexOf(this.activeTab) + 1)
                } else {
                    this.addTabRaw(tab)
                }
                return tab
            }
        }
        return null
    }

    /** Makes `tab` the active one, moving focus and visibility to it. */
    selectTab (tab: BaseTabComponent|null): void {
        if (tab && this._activeTab === tab) {
            this._activeTab.emitFocused()
            return
        }
        // Stepping through the MRU list shouldn't rewrite "last tab" on every step -
        // after a traversal it should still point at where the traversal started.
        if (!this.skipMRUUpdate) {
            if (this._activeTab && this.tabs.includes(this._activeTab)) {
                this.lastTabIndex = this.tabs.indexOf(this._activeTab)
            } else {
                this.lastTabIndex = 0
            }
        }
        if (this._activeTab) {
            this._activeTab.clearActivity()
            this._activeTab.emitBlurred()
            this._activeTab.emitVisibility(false)
        }
        this._activeTab = tab
        this.activeTabChange.next(tab)
        setTimeout(() => {
            this._activeTab?.emitFocused()
            this._activeTab?.emitVisibility(true)
        })
        const active = this._activeTab
        this.hostWindow.setTitle(active ? active.customTitle || active.title : undefined)

        // Keep the MRU list up-to-date. nextMRUTab/previousMRUTab set skipMRUUpdate so the
        // list stays stable while the user is cycling through it.
        if (!this.skipMRUUpdate && tab) {
            this._mruTabs = [tab, ...this._mruTabs.filter(t => t !== tab)]
            // Any non-MRU selection commits an ongoing traversal.
            this.mruTraversalIndex = 0
            this.mruTraversing = false
        }
    }

    /** The top-level split tab containing `tab`, or null. */
    getParentTab (tab: BaseTabComponent): SplitTabComponent|null {
        for (const topLevelTab of this.tabs) {
            if (topLevelTab instanceof SplitTabComponent) {
                if (topLevelTab.getAllTabs().includes(tab)) {
                    return topLevelTab
                }
            }
        }
        return null
    }

    /** Switches between the current tab and the previously active one */
    toggleLastTab (): void {
        if (!this.lastTabIndex || this.lastTabIndex >= this.tabs.length) {
            this.lastTabIndex = 0
        }
        this.selectTab(this.tabs[this.lastTabIndex])
    }

    /**
     * Switch to the next tab in Most-Recently-Used order.
     * Call {@link commitMRUTraversal} when the user releases the modifier key.
     */
    nextMRUTab (): void {
        this.stepMRUTab(1)
    }

    /**
     * Switch to the previous tab in Most-Recently-Used order.
     * Call {@link commitMRUTraversal} when the user releases the modifier key.
     */
    previousMRUTab (): void {
        this.stepMRUTab(-1)
    }

    private stepMRUTab (delta: number): void {
        const count = this._mruTabs.length
        if (count <= 1) {
            return
        }
        if (!this.mruTraversing) {
            this.mruTraversing = true
            this.mruTraversalIndex = 0
        }
        this.mruTraversalIndex = (this.mruTraversalIndex + delta + count) % count
        this.skipMRUUpdate = true
        this.selectTab(this._mruTabs[this.mruTraversalIndex])
        this.skipMRUUpdate = false
    }

    /**
     * Finish an MRU traversal session: move the currently-previewed tab to the
     * front of the MRU list so the next traversal starts from it.
     * Should be called when the user releases the modifier key.
     */
    commitMRUTraversal (): void {
        if (!this.mruTraversing || !this._mruTabs.length) {
            this.mruTraversing = false
            return
        }
        const selectedTab = this._mruTabs[this.mruTraversalIndex]
        this.mruTraversing = false
        this.mruTraversalIndex = 0
        this._mruTabs = [selectedTab, ...this._mruTabs.filter(t => t !== selectedTab)]
    }

    /** Selects the tab to the right, wrapping if `appearance.cycleTabs` is on. */
    nextTab (): void {
        if (!this._activeTab) {
            return
        }
        if (this.tabs.length > 1) {
            const tabIndex = this.tabs.indexOf(this._activeTab)
            if (tabIndex < this.tabs.length - 1) {
                this.selectTab(this.tabs[tabIndex + 1])
            } else if (this.config.store.appearance.cycleTabs) {
                this.selectTab(this.tabs[0])
            }
        }
    }

    /** Selects the tab to the left, wrapping if `appearance.cycleTabs` is on. */
    previousTab (): void {
        if (!this._activeTab) {
            return
        }
        if (this.tabs.length > 1) {
            const tabIndex = this.tabs.indexOf(this._activeTab)
            if (tabIndex > 0) {
                this.selectTab(this.tabs[tabIndex - 1])
            } else if (this.config.store.appearance.cycleTabs) {
                this.selectTab(this.tabs[this.tabs.length - 1])
            }
        }
    }

    /** Moves the active tab one place left, within the pinned or unpinned group it belongs to. */
    moveSelectedTabLeft (): void {
        if (!this._activeTab) {
            return
        }
        if (this.tabs.length > 1) {
            const tabIndex = this.tabs.indexOf(this._activeTab)
            const bounds = this.getTabReorderBounds(this._activeTab)
            if (tabIndex > bounds.min) {
                this.swapTabs(this._activeTab, this.tabs[tabIndex - 1])
            } else if (this.config.store.appearance.cycleTabs && bounds.max > bounds.min) {
                this.moveTabToIndex(this._activeTab, bounds.max)
            }
        }
    }

    /** Moves the active tab one place right, within the pinned or unpinned group it belongs to. */
    moveSelectedTabRight (): void {
        if (!this._activeTab) {
            return
        }
        if (this.tabs.length > 1) {
            const tabIndex = this.tabs.indexOf(this._activeTab)
            const bounds = this.getTabReorderBounds(this._activeTab)
            if (tabIndex < bounds.max) {
                this.swapTabs(this._activeTab, this.tabs[tabIndex + 1])
            } else if (this.config.store.appearance.cycleTabs && bounds.max > bounds.min) {
                this.moveTabToIndex(this._activeTab, bounds.min)
            }
        }
    }

    /** Swaps two tabs' places; does nothing if only one of them is pinned. */
    swapTabs (a: BaseTabComponent, b: BaseTabComponent): void {
        const i1 = this.tabs.indexOf(a)
        const i2 = this.tabs.indexOf(b)
        if (i1 === -1 || i2 === -1 || a.pinned !== b.pinned) {
            return
        }
        const tabs = [...this._tabs]
        tabs[i1] = b
        tabs[i2] = a
        this.tabs = tabs
        this.tabsChanged.next()
    }

    /** How many tabs are pinned. */
    getPinnedTabCount (): number {
        return this.tabs.filter(x => x.pinned).length
    }

    /** Pins a tab and moves it to the end of the pinned group. */
    pinTab (tab: BaseTabComponent): void {
        if (tab.pinned) {
            return
        }
        tab.pinned = true
        this.moveTabToIndex(tab, this.getPinnedTabCount() - 1)
    }

    /** Unpins a tab and moves it to the start of the unpinned group. */
    unpinTab (tab: BaseTabComponent): void {
        if (!tab.pinned) {
            return
        }
        tab.pinned = false
        this.moveTabToIndex(tab, this.getPinnedTabCount())
    }

    /** Pins or unpins the tab. */
    toggleTabPinned (tab: BaseTabComponent): void {
        if (tab.pinned) {
            this.unpinTab(tab)
        } else {
            this.pinTab(tab)
        }
    }

    /** The first and last index `tab` may be moved to. */
    getTabReorderBounds (tab: BaseTabComponent): { min: number, max: number } {
        if (!this.tabs.includes(tab)) {
            return { min: 0, max: Math.max(this.tabs.length - 1, 0) }
        }
        if (tab.pinned) {
            return {
                min: 0,
                max: Math.max(this.getPinnedTabCount() - 1, 0),
            }
        }
        return {
            min: this.getPinnedTabCount(),
            max: Math.max(this.tabs.length - 1, 0),
        }
    }

    /** Limits `index` to what {@link getTabReorderBounds} allows. */
    clampTabIndexToBounds (tab: BaseTabComponent, index: number): number {
        const bounds = this.getTabReorderBounds(tab)
        return Math.max(bounds.min, Math.min(bounds.max, index))
    }

    /** Moves a tab, keeping it within its reorder bounds. */
    moveTabToIndex (tab: BaseTabComponent, index: number): void {
        const currentIndex = this.tabs.indexOf(tab)
        if (currentIndex === -1) {
            return
        }
        const targetIndex = this.clampTabIndexToBounds(tab, index)
        if (currentIndex === targetIndex) {
            this.tabsChanged.next()
            return
        }
        const tabs = [...this._tabs]
        tabs.splice(currentIndex, 1)
        tabs.splice(targetIndex, 0, tab)
        this.tabs = tabs
        this.tabsChanged.next()
    }

    /** Asks the user for a custom title for the tab. */
    renameTab (tab: BaseTabComponent): void {
        const modal = this.modals.open<{ value: string }, string>(RenameTabModal, { value: tab.customTitle || tab.title })
        modal.result.then(result => {
            tab.setCustomTitle(result)
            if (tab === this._activeTab) {
                this.hostWindow.setTitle(tab.customTitle || tab.title)
            }
            this.emitTabsChanged()
        }).catch(() => null)
    }

    /** @hidden */
    emitTabsChanged (): void {
        this.tabsChanged.next()
    }

    /**
     * Destroys a top-level tab, keeping its recovery token for {@link reopenLastTab}.
     *
     * @param checkCanClose - Let the tab and the user keep it open
     * @param confirmed - The user has already agreed to close it
     * @param context - Shared by the tabs of one multi-tab close, for "Disconnect all"
     */
    async closeTab (tab: BaseTabComponent, checkCanClose?: boolean, ignorePinned = false, confirmed = false, context?: TabCloseContext): Promise<void> {
        if (!this.tabs.includes(tab)) {
            return
        }
        if (tab.effectivelyPinned && !ignorePinned) {
            return
        }
        // A double click on the close button must not ask twice
        if (checkCanClose && this.config.store.appearance.confirmTabClose && this.closingTabs.has(tab)) {
            return
        }
        this.closingTabs.add(tab)
        try {
            if (checkCanClose && !await this.canCloseTab(tab, confirmed, context)) {
                return
            }
            const token = await this.tabRecovery.getFullRecoveryToken(tab, { includeState: true })
            if (token) {
                this.closedTabsStack.push(token)
                this.closedTabsStack = this.closedTabsStack.slice(-5)
            }
            tab.destroy()
        } finally {
            this.closingTabs.delete(tab)
        }
    }

    /** Closes several tabs; with "Ask before closing a tab" on, asks once for all of them */
    async closeTabs (tabs: BaseTabComponent[]): Promise<void> {
        tabs = tabs.filter(x => !x.effectivelyPinned)
        const askOnce = tabs.length > 1 && this.config.store.appearance.confirmTabClose
        if (askOnce && !await this.askToClose(this.translate.instant(_('Close {count} tabs?'), { count: tabs.length }))) {
            return
        }
        // One at a time, so each tab's own prompt comes alone and can offer "Disconnect all"
        const context: TabCloseContext|undefined = tabs.length > 1 ? { disconnectAll: false } : undefined
        for (const tab of tabs) {
            await this.closeTab(tab, true, false, askOnce, context)
        }
    }

    /** Closes a pane; when that closes its tab, it may have to be confirmed */
    async closePane (pane: BaseTabComponent): Promise<void> {
        const parent = this.getParentTab(pane)
        const closing = parent?.getAllTabs().length === 1 ? parent : pane
        if (this.tabs.includes(closing) && this.config.store.appearance.confirmTabClose) {
            await this.closeTab(closing, true)
        } else {
            pane.destroy()
        }
    }

    private async canCloseTab (tab: BaseTabComponent, confirmed: boolean, context?: TabCloseContext): Promise<boolean> {
        const canClose = await tab.canClose(context)
        if (canClose !== true || confirmed || !this.config.store.appearance.confirmTabClose) {
            return !!canClose
        }
        const agreed = await this.askToClose(this.translate.instant(_('Close "{name}"?'), { name: tab.customTitle || tab.title }))
        // The tab may have closed itself while the question was open
        return agreed && this.tabs.includes(tab)
    }

    private async askToClose (message: string): Promise<boolean> {
        return (await this.platform.showMessageBox({
            type: 'warning',
            message,
            buttons: [
                this.translate.instant(_('Close')),
                this.translate.instant(_('Cancel')),
            ],
            defaultId: 0,
            cancelId: 1,
        })).response === 0
    }

    /** Opens a copy of the tab next to it, made from its recovery token; null if it has none. */
    async duplicateTab (tab: BaseTabComponent): Promise<BaseTabComponent|null> {
        const dup = await this.tabsService.duplicate(tab)
        if (dup) {
            this.addTabRaw(dup, this.tabs.indexOf(tab) + 1)
        }
        return dup
    }

    /** Replaces a tab with a freshly recovered copy of itself; null if it can't be recovered. */
    async restartTab (tab: BaseTabComponent): Promise<BaseTabComponent|null> {
        if (!this.tabs.includes(tab)) {
            return null
        }

        const token = await this.tabRecovery.getFullRecoveryToken(tab, { includeState: true })
        if (!token) {
            return null
        }

        const recoveredTab = await this.tabRecovery.recoverTab(token)
        if (!recoveredTab) {
            return null
        }

        const reopened = this.tabsService.create(recoveredTab)
        this.addTabRaw(reopened, this.tabs.indexOf(tab) + 1)
        await this.closeTab(tab, false, true)

        return reopened
    }

    /**
     * Attempts to close all tabs, returns false if one of the tabs blocked closure
     */
    async closeAllTabs (): Promise<boolean> {
        if (!await canCloseTabs(this.tabs)) {
            return false
        }
        for (const tab of this.tabs) {
            tab.destroy(true)
        }
        return true
    }

    /** Closes the window (or hides it to the tray), asking first where configured and letting tabs refuse. */
    async closeWindow (): Promise<void> {
        if (await this.hostWindow.hideToTray()) {
            return
        }
        if (!await this.confirmClose()) {
            return
        }
        await this.tabRecovery.saveTabs(this.tabs)
        this.tabRecovery.enabled = false
        if (await this.closeAllTabs()) {
            this.hostWindow.close()
        } else {
            this.tabRecovery.enabled = true
        }
    }

    /** Tabby Web has its own `beforeunload` prompt, so this is for the desktop app only */
    private async confirmClose (): Promise<boolean> {
        if (!this.config.store.confirmClose || this.hostApp.platform === Platform.Web) {
            return true
        }
        // A second close request while the dialog is up must not stack another one
        if (this.closeConfirmationOpen) {
            return false
        }
        this.closeConfirmationOpen = true
        // The question is in-app: a close from the taskbar of a minimised window would hide it
        this.hostWindow.bringToFront()
        try {
            return (await this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant(_('Close Tabby?')),
                detail: this.translate.instant(_('You can turn this question off in Settings > Window.')),
                buttons: [
                    this.translate.instant(_('Close')),
                    this.translate.instant(_('Cancel')),
                ],
                defaultId: 0,
                cancelId: 1,
            })).response === 0
        } finally {
            this.closeConfirmationOpen = false
        }
    }

    /** @hidden */
    emitReady (): void {
        this.ready.next()
        this.ready.complete()
        this.hostApp.emitReady()
    }

    /** @hidden */
    emitTabDragStarted (tab: BaseTabComponent): void {
        this.tabDragActive.next(tab)
    }

    /** @hidden */
    emitTabDragEnded (): void {
        this.tabDragActive.next(null)
    }

    /**
     * Returns an observable that fires once
     * the tab's internal "process" (see {@link BaseTabProcess}) completes
     */
    observeTabCompletion (tab: BaseTabComponent): Observable<void> {
        if (!this.completionObservers.has(tab)) {
            const observer = new CompletionObserver(tab)
            observer.destroyed$.subscribe(() => {
                this.stopObservingTabCompletion(tab)
            })
            this.completionObservers.set(tab, observer)
        }
        return this.completionObservers.get(tab)!.done$
    }

    /** Forgets the observer of {@link observeTabCompletion} for this tab. */
    stopObservingTabCompletion (tab: BaseTabComponent): void {
        this.completionObservers.delete(tab)
    }

    /** @deprecated use {@link SelectorService.show} */
    showSelector <T> (name: string, options: SelectorOption<T>[]): Promise<T> {
        return this.selector.show(name, options)
    }

    /** Moves every pane but the first into its own tab; returns the new tabs. */
    explodeTab (tab: SplitTabComponent): SplitTabComponent[] {
        const result: SplitTabComponent[] = []
        for (const child of tab.getAllTabs().slice(1)) {
            tab.removeTab(child)
            result.push(this.wrapAndAddTab(child))
        }
        return result
    }

    /** Gathers the panes of all tabs into `into`, arranged as a grid. */
    combineTabsInto (into: SplitTabComponent): void {
        this.explodeTab(into)

        let allChildren: BaseTabComponent[] = []
        for (const tab of this.tabs) {
            if (into === tab) {
                continue
            }
            let children = [tab]
            if (tab instanceof SplitTabComponent) {
                children = tab.getAllTabs()
            }
            allChildren = allChildren.concat(children)
        }

        let x = 1
        let previous: BaseTabComponent|null = null
        const stride = Math.ceil(Math.sqrt(allChildren.length + 1))
        for (const child of allChildren) {
            into.add(child, x ? previous : null, x ? 'r' : 'b')
            previous = child
            x = (x + 1) % stride
        }

        into.equalize()
    }
}
