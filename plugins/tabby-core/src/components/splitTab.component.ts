import { Observable, Subject, takeWhile } from 'rxjs'
import { Injectable, Injector } from '../di'
import { Version } from '../reactive'
import { SplitTabView } from './splitTab.view'
import { BaseTabComponent, BaseTabProcess, GetRecoveryTokenOptions } from './baseTab.component'
import { TabRecoveryProvider, RecoveryToken } from '../api/tabRecovery'
import type { TabTransfer } from '../api/tabTransfer'
import { TabsService, NewTabParameters } from '../services/tabs.service'
import { HotkeysService } from '../services/hotkeys.service'
import { TabRecoveryService } from '../services/tabRecovery.service'
import { AppService } from '../services/app.service'
import { SplitContainer, SplitOrientation, findSpannerSegment, isolateSpannerSegment, moveSpanner, swapPanes } from './splitContainer'
import { canCloseTabs, TabCloseContext, TabCloseResult } from '../tabClose'

/** A side: right, top, bottom or left. */
export type SplitDirection = 'r' | 't' | 'b' | 'l'
/** `h` and `v` grow the focused pane horizontally or vertically; `dh` and `dv` shrink it. */
export type ResizeDirection = 'v' | 'h' | 'dv' | 'dh'
export { SplitContainer }
export type { SplitOrientation }

/**
 * Represents a spanner (draggable border between two split areas)
 */
export interface SplitSpannerInfo {
    container: SplitContainer

    /**
     * Number of the right/bottom split in the container
     */
    index: number
}

/** Position and size of a pane, in percent of the split tab. */
export interface SplitPaneGeometry {
    x: number
    y: number
    w: number
    h: number
}

/**
 * Represents a tab drop zone
 */
export type SplitDropZoneInfo = {
    x: number
    y: number
    w: number
    h: number
} & ({
    type: 'absolute'
    container: SplitContainer
    position: number
} | {
    type: 'relative'
    relativeTo?: BaseTabComponent|SplitContainer
    side: SplitDirection
})


/**
 * Split tab is a tab that contains other tabs and allows further splitting them
 * You'll mainly encounter it inside {@link AppService}.tabs
 *
 * The layout logic lives here; the view (`splitTab.view.tsx`) renders the
 * spanners, drop zones and pane labels. Child tabs' host elements are
 * inserted directly into this tab's host element and positioned by
 * {@link layout}, as before.
 */
@Injectable()
export class SplitTabComponent extends BaseTabComponent {
    static DIRECTIONS: SplitDirection[] = ['t', 'r', 'b', 'l']
    static hostTag = 'split-tab'
    static view = SplitTabView

    /**
     * Bumped after every {@link layout}: views read {@link _spanners}, {@link _dropZones},
     * {@link getAllTabs} and {@link getPaneGeometry} after tracking it.
     * @hidden
     */
    readonly layoutVersion = new Version('split-layout')

    /**
     * Top-level split container
     */
    root: SplitContainer

    /** @hidden */
    _recoveredState: any

    /** @hidden */
    _spanners: SplitSpannerInfo[] = []

    /** @hidden */
    _dropZones: SplitDropZoneInfo[] = []

    /** @hidden */
    _allFocusMode = false

    /** @hidden Panes an {@link _allFocusMode} broadcast reaches and highlights; null is every pane */
    _broadcastPanes: BaseTabComponent[]|null = null

    /** The pane whose progress this tab is currently showing */
    private progressSource: BaseTabComponent|null = null

    /** @hidden */
    _spannerResizing = false

    /** @hidden */
    _tabDragActive = false

    /**
     * Disables display of dynamic window/tab title provided by the shell
     */
    disableDynamicTitle = false

    /** @hidden */
    private focusedTab: BaseTabComponent|null = null
    private maximizedTab: BaseTabComponent|null = null
    private viewRefs: Map<BaseTabComponent, HTMLElement> = new Map()
    private paneGeometries = new Map<BaseTabComponent, SplitPaneGeometry>()
    private broadcastMarks = new Set<BaseTabComponent>()
    private swapSource: BaseTabComponent|null = null
    private cancelSwapOnEscape: ((event: KeyboardEvent) => void)|null = null

    private tabAdded = new Subject<BaseTabComponent>()
    private tabAdopted = new Subject<BaseTabComponent>()
    private tabRemoved = new Subject<BaseTabComponent>()
    private splitAdjusted = new Subject<SplitSpannerInfo>()
    private focusChanged = new Subject<BaseTabComponent>()
    private initialized = new Subject<void>()

    /** Emits each pane added to this split, after it is attached. */
    get tabAdded$ (): Observable<BaseTabComponent> { return this.tabAdded }

    /**
     * Fired when an existing top-level tab is dragged into this tab
     */
    get tabAdopted$ (): Observable<BaseTabComponent> { return this.tabAdopted }

    /** Emits each pane removed from this split. */
    get tabRemoved$ (): Observable<BaseTabComponent> { return this.tabRemoved }

    /**
     * Fired when split ratio is changed for a given spanner
     */
    get splitAdjusted$ (): Observable<SplitSpannerInfo> { return this.splitAdjusted }

    /**
     * Fired when a different sub-tab gains focus
     */
    get focusChanged$ (): Observable<BaseTabComponent> { return this.focusChanged }

    /**
     * Fired once tab layout is created and child tabs can be added
     */
    get initialized$ (): Observable<void> { return this.initialized }

    /** @hidden */
    constructor (
        private hotkeys: HotkeysService,
        private tabsService: TabsService,
        private tabRecovery: TabRecoveryService,
        private app: AppService,
        injector: Injector,
    ) {
        super(injector)
        this.root = new SplitContainer()
        this.setTitle('')

        this.subscribeUntilDestroyed(this.app.tabDragActive$, tab => {
            this._tabDragActive = !!tab
            this.layoutVersion.bump()
        })

        this.focused$.subscribe(() => {
            this.getAllTabs().forEach(x => x.emitFocused())
            if (this.focusedTab) {
                this.focus(this.focusedTab)
            } else {
                this.focusAnyIn(this.root)
            }
        })
        this.blurred$.subscribe(() => {
            this.cancelPaneSwap()
            this.getAllTabs().forEach(x => x.emitBlurred())
        })
        this.visibility$.subscribe(visibility => this.getAllTabs().forEach(x => x.emitVisibility(visibility)))

        this.tabAdded$.subscribe(() => this.updateTitle())
        this.tabRemoved$.subscribe(() => this.updateTitle())

        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus || !this.focusedTab) {
                return
            }
            // ponytail: pane-nav-N stay here rather than nine palette commands
            const match = /^pane-nav-(\d)$/.exec(hotkey)
            if (match) {
                this.navigateSpecific(parseInt(match[1]) - 1)
            }
        })
    }

    /**
     * Runs once the host element exists (first insertion into a container):
     * child panes can be attached from now on.
     * @hidden
     */
    async ngAfterViewInit (): Promise<void> {
        if (this._recoveredState) {
            await this.recoverContainer(this.root, this._recoveredState)
            this.updateTitle()
            this.layout()
            setTimeout(() => {
                if (this.hasFocus) {
                    for (const tab of this.getAllTabs()) {
                        this.focus(tab)
                    }
                }
            }, 100)

            // Propagate visibility to new children
            this.emitVisibility(this.visibility.value)
        }
        this.initialized.next()
        this.initialized.complete()
    }

    /** @hidden */
    onDestroy (): void {
        this.tabAdded.complete()
        this.tabRemoved.complete()
        super.onDestroy()
    }

    /** @returns Flat list of all sub-tabs */
    getAllTabs (): BaseTabComponent[] {
        return this.root.getAllTabs()
    }

    /** The focused pane, or null before any pane was focused. */
    getFocusedTab (): BaseTabComponent|null {
        return this.focusedTab
    }

    /** The maximized pane, or null. */
    getMaximizedTab (): BaseTabComponent|null {
        return this.maximizedTab
    }

    /** Where `tab` is laid out, or null if it isn't a pane here. */
    getPaneGeometry (tab: BaseTabComponent): SplitPaneGeometry|null {
        return this.paneGeometries.get(tab) ?? null
    }

    /** Focuses a pane, blurring the others and ending another pane's maximized state. */
    focus (tab: BaseTabComponent): void {
        this.focusedTab = tab
        for (const x of this.getAllTabs()) {
            if (x !== tab) {
                x.emitBlurred()
            }
        }
        tab.emitFocused()
        this.focusChanged.next(tab)

        if (this.maximizedTab !== tab) {
            this.maximizedTab = null
        }
        this.layout()
    }

    /** Panes marked to receive a pane broadcast, in layout order; none marked means every pane */
    getBroadcastMarks (): BaseTabComponent[] {
        return this.getAllTabs().filter(t => this.broadcastMarks.has(t))
    }

    /** Whether the pane is marked to receive pane broadcasts. */
    isMarkedForBroadcast (tab: BaseTabComponent): boolean {
        return this.broadcastMarks.has(tab)
    }

    /** Marks or unmarks a pane for broadcasts. */
    toggleBroadcastMark (tab: BaseTabComponent): void {
        if (!this.broadcastMarks.delete(tab)) {
            this.broadcastMarks.add(tab)
        }
        this.layout()
    }

    /** Removes every broadcast mark, so broadcasts reach all panes again. */
    clearBroadcastMarks (): void {
        this.broadcastMarks.clear()
        this.layout()
    }

    /** Swaps the places of two panes of this tab; the focus stays with the pane it was on */
    swapPanes (a: BaseTabComponent, b: BaseTabComponent): void {
        if (!swapPanes(this.root, a, b)) {
            return
        }
        this.layout()
        this.recoveryStateChangedHint.next()
    }

    /** The pane waiting for the user to pick another to swap with, if any */
    getPaneSwapSource (): BaseTabComponent|null {
        return this.swapSource
    }

    /** Lets the user pick, by clicking, the pane to swap `tab` with; Esc cancels */
    startPaneSwap (tab: BaseTabComponent): void {
        this.cancelPaneSwap()
        this.swapSource = tab
        this.cancelSwapOnEscape = event => {
            if (event.key === 'Escape') {
                // Kept from the terminal and the global hotkeys
                event.preventDefault()
                event.stopImmediatePropagation()
                this.cancelPaneSwap()
            }
        }
        window.addEventListener('keydown', this.cancelSwapOnEscape, true)
        this.layoutVersion.bump()
    }

    /** Swaps the pane picked with {@link startPaneSwap} with `tab` */
    finishPaneSwap (tab: BaseTabComponent): void {
        const source = this.swapSource
        this.cancelPaneSwap()
        if (source) {
            this.swapPanes(source, tab)
        }
    }

    /** Abandons a swap started with {@link startPaneSwap}. */
    cancelPaneSwap (): void {
        if (this.cancelSwapOnEscape) {
            window.removeEventListener('keydown', this.cancelSwapOnEscape, true)
            this.cancelSwapOnEscape = null
        }
        if (this.swapSource) {
            this.swapSource = null
            this.layoutVersion.bump()
        }
    }

    /** Enlarges one pane over the others; null restores the layout. */
    maximize (tab: BaseTabComponent|null): void {
        this.maximizedTab = tab
        this.layout()
    }

    /**
     * Focuses the first available tab inside the given {@link SplitContainer}
     */
    focusAnyIn (parent?: BaseTabComponent | SplitContainer): void {
        if (!parent) {
            return
        }
        if (parent instanceof SplitContainer) {
            this.focusAnyIn(parent.children[0])
        } else {
            this.focus(parent)
        }
    }

    /** Same as {@link add} for a single tab. */
    addTab (tab: BaseTabComponent, relative: BaseTabComponent|null, side: SplitDirection): Promise<void> {
        return this.add(tab, relative, side)
    }

    /**
     * Inserts a new `tab` to the `side` of the `relative` tab
     */
    async add (thing: BaseTabComponent|SplitContainer, relative: BaseTabComponent|SplitContainer|null, side: SplitDirection): Promise<void> {
        if (thing instanceof SplitTabComponent) {
            const tab = thing
            thing = tab.root
            tab.root = new SplitContainer()
            for (const child of thing.getAllTabs()) {
                child.removeFromContainer()
            }
            tab.destroy()
        }

        let allTabs: BaseTabComponent[] = []
        if (thing instanceof BaseTabComponent) {
            allTabs = [thing]
        } else if (thing instanceof SplitContainer) {
            allTabs = thing.getAllTabs()
        }
        for (const tab of allTabs) {
            if (tab.parent instanceof SplitTabComponent) {
                tab.parent.removeTab(tab)
            }
            tab.removeFromContainer()
            tab.parent = this

            tab.emitVisibility(this.visibility.value)
        }

        let target = relative ? this.getParentOf(relative) : null
        if (!target) {
            // Rewrap the root container just in case the orientation isn't compatible
            target = new SplitContainer()
            target.orientation = ['l', 'r'].includes(side) ? 'h' : 'v'
            target.children = [this.root]
            target.ratios = [1]
            this.root = target
        }

        let insertIndex = relative
            ? target.children.indexOf(relative) + ('tl'.includes(side) ? 0 : 1)
            : 'tl'.includes(side) ? 0 : -1

        if (
            target.orientation === 'v' && ['l', 'r'].includes(side) ||
            target.orientation === 'h' && ['t', 'b'].includes(side)
        ) {
            // Inserting into a container but the orientation isn't compatible
            const newContainer = new SplitContainer()
            newContainer.orientation = ['l', 'r'].includes(side) ? 'h' : 'v'
            newContainer.children = relative ? [relative] : []
            newContainer.ratios = [1]
            target.children.splice(relative ? target.children.indexOf(relative) : -1, 1, newContainer)
            target = newContainer
            insertIndex = 'tl'.includes(side) ? 0 : 1
        }

        for (let i = 0; i < target.children.length; i++) {
            target.ratios[i] *= target.children.length / (target.children.length + 1)
        }
        if (insertIndex === -1) {
            insertIndex = target.ratios.length
        }
        target.ratios.splice(insertIndex, 0, 1 / (target.children.length + 1))
        target.children.splice(insertIndex, 0, thing)

        this.recoveryStateChangedHint.next()

        await this.initialized$.toPromise()

        for (const tab of thing instanceof SplitContainer ? thing.getAllTabs() : [thing]) {
            this.attachTabView(tab)
            this.onAfterTabAdded(tab)
        }

        this.root.normalize()
    }

    /** Detaches a pane without destroying it; the split destroys itself once empty. */
    removeTab (tab: BaseTabComponent): void {
        const parent = this.getParentOf(tab)
        if (!parent) {
            return
        }
        const index = parent.children.indexOf(tab)
        parent.ratios.splice(index, 1)
        parent.children.splice(index, 1)

        tab.removeFromContainer()
        tab.parent = null
        this.viewRefs.delete(tab)
        this.broadcastMarks.delete(tab)
        if (this.swapSource === tab) {
            this.cancelPaneSwap()
        }
        this.clearProgressFrom(tab)

        this.layout()

        this.tabRemoved.next(tab)
        if (this.root.children.length === 0) {
            this.destroy()
        } else {
            this.focusAnyIn(parent)
        }
    }

    /**
     * Replaces the whole pane tree, e.g. from a layout owned elsewhere (tmux). Panes kept
     * in `root` stay attached; the caller destroys the ones it dropped.
     */
    async setLayout (root: SplitContainer): Promise<void> {
        const previous = this.getAllTabs()
        const next = root.getAllTabs()
        this.root = root
        for (const tab of previous) {
            if (!next.includes(tab)) {
                tab.removeFromContainer()
                tab.parent = null
                this.viewRefs.delete(tab)
                this.broadcastMarks.delete(tab)
                if (this.swapSource === tab) {
                    this.cancelPaneSwap()
                }
                this.clearProgressFrom(tab)
                this.tabRemoved.next(tab)
            }
        }
        await this.initialized$.toPromise()
        for (const tab of next) {
            if (!previous.includes(tab)) {
                tab.parent = this
                tab.emitVisibility(this.visibility.value)
                this.attachTabView(tab)
                this.onAfterTabAdded(tab)
            }
        }
        this.layout()
        this.recoveryStateChangedHint.next()
    }

    /** Puts `newTab` in the place of `tab`, which is detached but not destroyed. */
    replaceTab (tab: BaseTabComponent, newTab: BaseTabComponent): void {
        const parent = this.getParentOf(tab)
        if (!parent) {
            return
        }
        const position = parent.children.indexOf(tab)
        parent.children[position] = newTab
        tab.removeFromContainer()
        this.attachTabView(newTab)
        tab.parent = null
        newTab.parent = this
        this.broadcastMarks.delete(tab)
        if (this.swapSource === tab) {
            this.cancelPaneSwap()
        }
        this.clearProgressFrom(tab)
        this.recoveryStateChangedHint.next()
        this.onAfterTabAdded(newTab)
        this.updateTitle()
    }

    /**
      * Changes the size of the focused pane in the given direction
      */
    resizePane (direction: ResizeDirection): void {
        const resizeStep = this.config.store.terminal.paneResizeStep

        // The direction of the resize pane, vertically or horizontally
        let directionvh: SplitOrientation = 'h'

        const isDecreasing: boolean = direction === 'dv' || direction === 'dh'

        if (direction === 'dh') {
            directionvh = 'h'
        }
        if (direction === 'dv') {
            directionvh = 'v'
        }
        if (direction === 'h') {
            directionvh = 'h'
        }
        if (direction === 'v') {
            directionvh = 'v'
        }
        if (!this.focusedTab) {
            console.debug('No currently focused tab')
            return
        }

        let currentContainer: BaseTabComponent | SplitContainer = this.focusedTab
        let child: BaseTabComponent | SplitContainer | null = this.focusedTab
        let curSplitOrientation: SplitOrientation | null = null

        // Find the first split that is in the orientations that the user chooses to change
        while (curSplitOrientation !== directionvh) {
            const parentContainer = this.getParentOf(currentContainer)
            if (!parentContainer) {
                return
            }
            child = currentContainer
            currentContainer = parentContainer
            if (currentContainer instanceof SplitContainer) {
                curSplitOrientation = currentContainer.orientation
            }
        }

        if (!(currentContainer instanceof SplitContainer)) {
            return
        }

        // Determine which index in the ratios refers to the child that will be modified
        const currentChildIndex = currentContainer.children.indexOf(child)

        let updatedRatio = 0
        if (isDecreasing) {
            updatedRatio = currentContainer.ratios[currentChildIndex] - resizeStep
            if (updatedRatio < 0) {
                return
            }
        } else {
            updatedRatio = currentContainer.ratios[currentChildIndex] + resizeStep
            if (updatedRatio > 1) {
                return
            }
        }

        currentContainer.ratios[currentChildIndex] = updatedRatio
        this.layout()
    }

    private getPaneRect (pane: BaseTabComponent): DOMRect {
        const element = this.viewRefs.get(pane)!
        return element.getBoundingClientRect()
    }

    /** The closest pane entirely on that side of `from`, or `from` itself if there is none. */
    getNearestPaneInDirection (from: BaseTabComponent, direction: SplitDirection): BaseTabComponent {
        const rect = this.getPaneRect(from)

        let nearest: BaseTabComponent | null = null
        let nearestDistance = Infinity

        let panes = this.getAllTabs().map(pane => ({ pane, rect: this.getPaneRect(pane) }))

        if (direction === 'l') {
            panes = panes.filter(pane => pane.rect.right <= rect.left)
        } else if (direction === 'r') {
            panes = panes.filter(pane => pane.rect.left >= rect.right)
        } else if (direction === 't') {
            panes = panes.filter(pane => pane.rect.bottom <= rect.top)
        } else {
            panes = panes.filter(pane => pane.rect.top >= rect.bottom)
        }

        for (const pane of panes) {
            if (pane.pane === from) {
                continue
            }
            const distance = Math.abs(rect.left + rect.width / 2 - pane.rect.left - pane.rect.width / 2) + Math.abs(rect.top + rect.height / 2 - pane.rect.top - pane.rect.height / 2)
            if (distance < nearestDistance) {
                nearest = pane.pane
                nearestDistance = distance
            }
        }

        return nearest ?? from
    }

    /**
     * Moves focus in the given direction
     */
    navigate (dir: SplitDirection): void {
        if (!this.focusedTab) {
            return
        }

        this.focus(this.getNearestPaneInDirection(this.focusedTab, dir))
    }

    /** Moves focus `delta` panes forward in layout order, wrapping around. */
    navigateLinear (delta: number): void {
        if (!this.focusedTab) {
            return
        }

        const relativeTo: BaseTabComponent = this.focusedTab
        const all = this.getAllTabs()
        const target = all[(all.indexOf(relativeTo) + delta + all.length) % all.length]
        this.focus(target)
    }

    /** Focuses the pane at this zero-based position in layout order, if there is one. */
    navigateSpecific (target: number): void {
        const all = this.getAllTabs()
        if (target >= all.length) {
            return
        }

        this.focus(all[target])
    }

    /** Duplicates `tab` into a new pane on the given side; null if it can't be duplicated. */
    async splitTab (tab: BaseTabComponent, dir: SplitDirection): Promise<BaseTabComponent|null> {
        const newTab = await this.tabsService.duplicate(tab)
        if (newTab) {
            await this.addTab(newTab, tab, dir)
        }
        return newTab
    }

    /**
     * @returns the immediate parent of `tab`
     */
    getParentOf (tab: BaseTabComponent | SplitContainer, root?: SplitContainer): SplitContainer|null {
        root = root ?? this.root
        for (const child of root.children) {
            if (child instanceof SplitContainer) {
                const r = this.getParentOf(tab, child)
                if (r) {
                    return r
                }
            }
            if (child === tab) {
                return root
            }
        }
        return null
    }

    /** @hidden */
    canClose (context?: TabCloseContext): Promise<TabCloseResult> {
        return canCloseTabs(this.getAllTabs(), context)
    }

    /** @hidden */
    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<any> {
        const token = await this.root.serialize(this.tabRecovery, options)
        // Panes without a token (tmux panes) would come back as an empty tab
        const hasPane = (t: any): boolean => t.children.some(c => c && (c.type !== 'app:split-tab' || hasPane(c)))
        return hasPane(token) ? token : null
    }

    /** Moves with every pane, or not at all */
    async prepareTransfer (): Promise<TabTransfer|null> {
        const transfers = new Map<BaseTabComponent, TabTransfer>()
        const cancelAll = () => Promise.all([...transfers.values()].map(t => t.cancel().catch(() => null)))
        try {
            for (const tab of this.getAllTabs()) {
                const transfer = await tab.prepareTransfer()
                if (!transfer) {
                    await cancelAll()
                    return null
                }
                transfers.set(tab, transfer)
            }
            const token = await this.root.serialize(this.tabRecovery, { includeState: true }, transfers)
            return {
                token,
                commit: async () => {
                    await Promise.all([...transfers.values()].map(t => t.commit()))
                },
                cancel: async () => {
                    await cancelAll()
                },
            }
        } catch (error) {
            await cancelAll()
            throw error
        }
    }

    /** @hidden */
    async getCurrentProcess (): Promise<BaseTabProcess|null> {
        return (await Promise.all(this.getAllTabs().map(x => x.getCurrentProcess()))).find(x => !!x) ?? null
    }

    /** @hidden */
    onSpannerAdjusted (spanner: SplitSpannerInfo): void {
        this.layout()
        this.splitAdjusted.next(spanner)
    }

    /**
     * The part of a spanner that moves on its own when dragged with Shift at
     * `at` (percent of the tab along the spanner), in percent of the tab
     * @hidden
     */
    getSpannerSegment (spanner: SplitSpannerInfo, at: number): { start: number, end: number }|null {
        const c = spanner.container
        const [origin, length] = c.orientation === 'h' ? [c.y, c.h] : [c.x, c.w]
        const segment = findSpannerSegment(c, spanner.index, (at - origin) / length)
        return segment && { start: origin + segment.start * length, end: origin + segment.end * length }
    }

    /**
     * Moves only the segment of a spanner around `at` by `delta`, both in
     * percent of the tab, restructuring the tree so the panes along the rest
     * of the spanner keep their size
     * @hidden
     */
    resizeSpannerSegment (spanner: SplitSpannerInfo, at: number, delta: number): void {
        const c = spanner.container
        const [origin, length] = c.orientation === 'h' ? [c.y, c.h] : [c.x, c.w]
        const target = isolateSpannerSegment(c, spanner.index, (at - origin) / length) ?? spanner
        // Lays out the new containers so their size is known
        this.layout()
        moveSpanner(target, delta)
        this.recoveryStateChangedHint.next()
        this.onSpannerAdjusted(target)
    }

    /** @hidden */
    onSpannerResizing (state: boolean): void {
        this._spannerResizing = state
        this.layoutVersion.bump()
    }

    /** @hidden */
    onTabDropped (tab: BaseTabComponent, zone: SplitDropZoneInfo) {
        if (tab === this) {
            return
        }

        if (zone.type === 'relative') {
            this.add(tab, zone.relativeTo ?? null, zone.side)
        } else {
            this.add(tab, zone.container.children[zone.position], zone.container.orientation === 'h' ? 'r' : 'b')
        }
        this.tabAdopted.next(tab)
    }

    destroy (): void {
        this.cancelPaneSwap()
        for (const x of this.getAllTabs()) {
            x.destroy()
        }
        super.destroy()
    }

    /** Recomputes pane, spanner and drop zone positions from the tree. Call after changing ratios or children directly. */
    layout (): void {
        this.root.normalize()
        this._spanners = []
        this._dropZones = []
        this.paneGeometries.clear()
        this.layoutInternal(this.root, 0, 0, 100, 100)
        this.layoutVersion.bump()
    }

    clearActivity (): void {
        for (const tab of this.getAllTabs()) {
            tab.clearActivity()
        }
        super.clearActivity()
    }

    // Tracks this split's state too: panes arrive after the header first renders (recovery)
    get icon (): string|null {
        this.state.track()
        return this.getFocusedTab()?.icon ?? this.getAllTabs()[0]?.icon ?? null
    }

    set icon (icon: string|null) {
        for (const t of this.getAllTabs()) {
            t.icon = icon
        }
    }

    get color (): string|null {
        this.state.track()
        return this.getFocusedTab()?.color ?? this.getAllTabs()[0]?.color ?? null
    }

    set color (color: string|null) {
        for (const t of this.getAllTabs()) {
            t.color = color
        }
    }

    /** Makes the panes of every container the same size; call {@link layout} afterwards to apply it. */
    equalize (): void {
        this.root.normalize()
        this.root.equalize()
    }

    private updateTitle (): void {
        if (this.disableDynamicTitle) {
            return
        }
        const titles = [
            this.getFocusedTab()?.displayTitle,
            ...this.getAllTabs()
                .filter(x => x !== this.getFocusedTab())
                .map(x => x.displayTitle),
        ]
        // No focused pane yet while panes are being recovered
        this.setTitle([...new Set(titles.filter(Boolean))].join(' | '))
    }

    private attachTabView (tab: BaseTabComponent) {
        const host = this.hostElement
        if (!host) {
            throw new Error('SplitTabComponent: child attached before the split tab was rendered')
        }
        const element = tab.insertIntoContainer(host)
        this.viewRefs.set(tab, element)
        tab.addEventListenerUntilDestroyed(element, 'click', () => this.focus(tab))
        if (this.config.store.terminal.focusFollowsMouse) {
            tab.addEventListenerUntilDestroyed(element, 'mousemove', () => {
                if (this._spannerResizing || this._tabDragActive) {
                    return
                }
                this.focus(tab)
            })
        }

        tab.subscribeUntilDestroyed(
            this.observeUntilChildDetached(tab, tab.focused$),
            () => this.updateTitle(),
        )
        tab.subscribeUntilDestroyed(
            this.observeUntilChildDetached(tab, tab.titleChange$),
            () => this.updateTitle(),
        )
        tab.subscribeUntilDestroyed(
            this.observeUntilChildDetached(tab, tab.activity$),
            a => a ? this.displayActivity() : this.clearActivity(),
        )
        tab.subscribeUntilDestroyed(
            this.observeUntilChildDetached(tab, tab.progress$),
            // The child clears its own progress
            p => {
                if (p !== null) {
                    this.progressSource = tab
                    this.setProgress(p, null)
                } else {
                    this.clearProgressFrom(tab)
                }
            },
        )
        if (tab.title) {
            this.updateTitle()
        }
        tab.subscribeUntilDestroyed(
            this.observeUntilChildDetached(tab, tab.recoveryStateChangedHint$),
            () => {
                this.recoveryStateChangedHint.next()
            },
        )
        tab.destroyed$.subscribe(() => {
            this.removeTab(tab)
        })
    }

    // A pane that closes or is moved away never reports the end of its progress
    private clearProgressFrom (tab: BaseTabComponent) {
        if (this.progressSource === tab) {
            this.progressSource = null
            this.setProgress(null)
        }
    }

    private observeUntilChildDetached<T> (tab: BaseTabComponent, event: Observable<T>): Observable<T> {
        return event.pipe(takeWhile(() => {
            return this.getAllTabs().includes(tab)
        }))
    }

    private onAfterTabAdded (tab: BaseTabComponent) {
        setTimeout(() => {
            this.layout()
            this.tabAdded.next(tab)
            this.focus(tab)
        })
    }

    private layoutInternal (root: SplitContainer, x: number, y: number, w: number, h: number) {
        const size = root.orientation === 'v' ? h : w
        const sizes = root.ratios.map(ratio => ratio * size)
        const thickness = 10

        if (root === this.root) {
            this._dropZones.push({
                x: x - thickness / 2,
                y: y + thickness,
                w: thickness,
                h: h - thickness * 2,
                type: 'relative',
                side: 'l',
            })
            this._dropZones.push({
                x,
                y: y - thickness / 2,
                w,
                h: thickness,
                type: 'relative',
                side: 't',
            })
            this._dropZones.push({
                x: x + w - thickness / 2,
                y: y + thickness,
                w: thickness,
                h: h - thickness * 2,
                type: 'relative',
                side: 'r',
            })
            this._dropZones.push({
                x,
                y: y + h - thickness / 2,
                w,
                h: thickness,
                type: 'relative',
                side: 'b',
            })
        }

        root.x = x
        root.y = y
        root.w = w
        root.h = h

        let offset = 0
        root.children.forEach((child, i) => {
            const childX = root.orientation === 'v' ? x : x + offset
            const childY = root.orientation === 'v' ? y + offset : y
            const childW = root.orientation === 'v' ? w : sizes[i]
            const childH = root.orientation === 'v' ? sizes[i] : h
            if (child instanceof SplitContainer) {
                this.layoutInternal(child, childX, childY, childW, childH)
            } else {
                const geometry: SplitPaneGeometry = child === this.maximizedTab
                    ? { x: 5, y: 5, w: 90, h: 90 }
                    : { x: childX, y: childY, w: childW, h: childH }
                this.paneGeometries.set(child, geometry)
                const element = this.viewRefs.get(child)
                if (element) {
                    element.classList.toggle('child', true)
                    element.classList.toggle('maximized', child === this.maximizedTab)
                    element.classList.toggle('minimized', !!this.maximizedTab && child !== this.maximizedTab)
                    element.classList.toggle('focused', child === this.focusedTab
                        || this._allFocusMode && (this._broadcastPanes?.includes(child) ?? true))
                    element.style.left = `${geometry.x}%`
                    element.style.top = `${geometry.y}%`
                    element.style.width = `${geometry.w}%`
                    element.style.height = `${geometry.h}%`
                }
            }

            offset += sizes[i]

            if (i !== root.ratios.length - 1) {
                // Spanner area
                this._dropZones.push({
                    type: 'relative',
                    relativeTo: root.children[i],
                    side: root.orientation === 'v' ? 'b': 'r',
                    x: root.orientation === 'v' ? childX + thickness : childX + offset - thickness / 2,
                    y: root.orientation === 'v' ? childY + offset - thickness / 2 : childY + thickness,
                    w: root.orientation === 'v' ? childW - thickness * 2 : thickness,
                    h: root.orientation === 'v' ? thickness : childH - thickness * 2,
                })
            }

            // Sides
            if (root.orientation === 'v') {
                this._dropZones.push({
                    x: childX,
                    y: childY + thickness,
                    w: thickness,
                    h: childH - thickness * 2,
                    type: 'relative',
                    relativeTo: child,
                    side: 'l',
                })
                this._dropZones.push({
                    x: childX + w - thickness,
                    y: childY + thickness,
                    w: thickness,
                    h: childH - thickness * 2,
                    type: 'relative',
                    relativeTo: child,
                    side: 'r',
                })
            } else {
                this._dropZones.push({
                    x: childX + thickness,
                    y: childY,
                    w: childW - thickness * 2,
                    h: thickness,
                    type: 'relative',
                    relativeTo: child,
                    side: 't',
                })
                this._dropZones.push({
                    x: childX + thickness,
                    y: childY + childH - thickness,
                    w: childW - thickness * 2,
                    h: thickness,
                    type: 'relative',
                    relativeTo: child,
                    side: 'b',
                })
            }

            if (i !== 0) {
                this._spanners.push({
                    container: root,
                    index: i,
                })
            }
        })
    }

    private async recoverContainer (root: SplitContainer, state: any) {
        await SplitContainer.deserialize(state, async childState => {
            const recovered = await this.tabRecovery.recoverTab(childState)
            if (!recovered) {
                return null
            }
            const tab = this.tabsService.create(recovered)
            tab.parent = this
            this.attachTabView(tab)
            return tab
        }, root)
    }
}

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SplitTabRecoveryProvider extends TabRecoveryProvider<SplitTabComponent> {
    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:split-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<SplitTabComponent>> {
        return {
            type: SplitTabComponent,
            inputs: { _recoveredState: recoveryToken },
        }
    }
}
