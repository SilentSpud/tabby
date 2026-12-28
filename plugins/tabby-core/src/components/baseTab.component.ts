import { Observable, Subject, BehaviorSubject, distinctUntilChanged, filter, debounce, timer } from 'rxjs'
import { Injectable, Injector } from '../di'
import { RecoveryToken } from '../api/tabRecovery'
import type { TabTransfer } from '../api/tabTransfer'
import { BaseComponent } from './base.component'
import { ConfigService } from '../services/config.service'
import type { TabCloseContext, TabCloseResult } from '../tabClose'
import { Version } from '../reactive'
import { TabHostView, TabView, createTabHostView } from './tabHost'

export type { TabView, TabViewProps } from './tabHost'

/**
 * Represents an active "process" inside a tab,
 * for example, a user process running inside a terminal tab
 */
export interface BaseTabProcess {
    name: string
}

/** What `BaseTabComponent.getRecoveryToken` should put in the token. */
export interface GetRecoveryTokenOptions {
    includeState: boolean
    /** Whether `includeState` also carries the terminal buffer; defaults to true */
    includeHistory?: boolean
}

/**
 * Progress shown on a tab: a percentage between 0 and 100,
 * `'indeterminate'` when the tab is busy without a known percentage, or `null` for none
 */
export type TabProgress = number | 'indeterminate' | null

/** What a program in the tab reports it is doing (OSC 7501), shown as a dot on the tab header */
export interface TabStatus {
    state: 'working'|'done'|'blocked'|'error'
    /** Plain text for the tooltip, already stripped of invisible formatting */
    label: string
}

/**
 * Abstract base class for tabs: a plain class holding the tab's state and
 * logic. Its visual part is a Solid component named by the static {@link view}
 * (see CONTRACTS.md, "Views and tabs").
 *
 * Header state (`title`, `customTitle`, `color`, `icon`, `pinned`,
 * `hasActivity`, `hasFocus`) is reactive: reading it inside a Solid
 * computation re-runs on change.
 */
@Injectable()
export abstract class BaseTabComponent extends BaseComponent {
    /**
     * The Solid component that renders this kind of tab. It receives
     * `{ tab }` and is mounted once per tab instance; subclasses inherit it.
     */
    static view?: TabView

    /** Tag name of the element that hosts the view (Angular's component selector) */
    static hostTag = 'tab-view'

    /**
     * Parent tab (usually a SplitTabComponent)
     */
    get parent (): BaseTabComponent|null { this.state.track(); return this._parent }
    set parent (value: BaseTabComponent|null) { this._parent = value; this.state.bump() }
    private _parent: BaseTabComponent|null = null

    /**
     * Current tab title
     */
    get title (): string { this.state.track(); return this._title }
    set title (value: string) { this._title = value; this.state.bump() }
    private _title = ''

    /**
     * User-defined title override
     */
    get customTitle (): string { this.state.track(); return this._customTitle }
    set customTitle (value: string) { this._customTitle = value; this.state.bump() }
    private _customTitle = ''

    /**
     * Whether the user-defined title is shown inside a split pane
     */
    get customTitleVisible (): boolean { this.state.track(); return this._customTitleVisible }
    set customTitleVisible (value: boolean) { this._customTitleVisible = value; this.state.bump() }
    private _customTitleVisible = true

    /**
     * Last tab activity state
     */
    get hasActivity (): boolean { this.state.track(); return this._hasActivity }
    set hasActivity (value: boolean) { this._hasActivity = value; this.state.bump() }
    private _hasActivity = false

    /** Status reported by a program in the tab, or null. */
    get status (): TabStatus|null { this.state.track(); return this._status }
    set status (value: TabStatus|null) { this._status = value; this.state.bump() }
    private _status: TabStatus|null = null

    /**
     * CSS color override for the tab's header
     */
    get color (): string|null { this.state.track(); return this._color }
    set color (value: string|null) { this._color = value; this.state.bump() }
    private _color: string|null = null

    /**
     * icon override for the tab's header
     */
    get icon (): string|null { this.state.track(); return this._icon }
    set icon (value: string|null) { this._icon = value; this.state.bump() }
    private _icon: string|null = null

    /** Pinned tabs are kept at the start of the tab bar. */
    get pinned (): boolean { this.state.track(); return this._pinned }

    set pinned (value: boolean) {
        this._pinned = value
        this.state.bump()
        this.recoveryStateChangedHint.next()
    }

    private _pinned = false

    /** Whether this tab or any tab containing it is pinned. */
    get effectivelyPinned (): boolean {
        if (this.pinned) {
            return true
        }

        let parent = this.parent
        while (parent) {
            if (parent.pinned) {
                return true
            }
            parent = parent.parent ?? null
        }

        return false
    }

    /** Whether the tab currently has focus. */
    get hasFocus (): boolean { this.state.track(); return this._hasFocus }
    set hasFocus (value: boolean) { this._hasFocus = value; this.state.bump() }
    private _hasFocus = false

    /**
     * Ping this if your recovery state has been changed and you want
     * your tab state to be saved sooner
     */
    protected recoveryStateChangedHint = new Subject<void>()

    /** Element the host view is currently inserted into */
    protected viewContainer?: HTMLElement

    /** The injector the tab was created with (used to render its view) */
    protected injector: Injector

    /** Version signal behind the reactive header getters */
    protected state = new Version('tab')

    private _hostView: TabHostView|null = null

    private titleChange = new Subject<string>()
    private focused = new Subject<void>()
    private blurred = new Subject<void>()
    protected visibility = new BehaviorSubject<boolean>(false)
    protected progress = new BehaviorSubject<TabProgress>(null)
    protected activity = new BehaviorSubject<boolean>(false)
    private destroyed = new Subject<void>()

    private _destroyCalled = false
    private progressClearDelay: number|null = 5000

    /** Emits when the tab gains focus. */
    get focused$ (): Observable<void> { return this.focused }
    /** Emits when the tab loses focus. */
    get blurred$ (): Observable<void> { return this.blurred }
    /** @hidden */
    get visibility$ (): Observable<boolean> { return this.visibility }
    /** Emits the title whenever the displayed one changes. */
    get titleChange$ (): Observable<string> { return this.titleChange.pipe(distinctUntilChanged()) }
    /** Emits the progress value on change, starting with the current one. */
    get progress$ (): Observable<TabProgress> { return this.progress.pipe(distinctUntilChanged()) }
    /** Emits true when the activity marker appears and false when it is cleared, starting with the current state. */
    get activity$ (): Observable<boolean> { return this.activity }
    /** Emits when the tab is destroyed, unless `destroy` was told to skip the event. */
    get destroyed$ (): Observable<void> { return this.destroyed }
    /** Emits when the tab's saved state is out of date, so the tabs are saved again. */
    get recoveryStateChangedHint$ (): Observable<void> { return this.recoveryStateChangedHint }

    protected config: ConfigService

    protected constructor (injector: Injector) {
        super()
        this.injector = injector
        this.config = injector.get(ConfigService)
        this.focused$.subscribe(() => {
            this.hasFocus = true
        })
        this.blurred$.subscribe(() => {
            this.hasFocus = false
        })
        this.subscribeUntilDestroyed(this.progress.pipe(
            filter(x => x !== null && this.progressClearDelay !== null),
            debounce(() => timer(this.progressClearDelay!)),
        ), () => {
            this.setProgress(null)
        })
    }

    /** Sets the dynamic title; `titleChange$` stays quiet while a custom title overrides it. */
    setTitle (title: string): void {
        this.title = title
        if (!this.customTitle) {
            this.titleChange.next(title)
        }
    }

    /** The custom title if set, otherwise the dynamic one. */
    get displayTitle (): string {
        return this.customTitle ? this.customTitle : this.title
    }

    /** Sets the user's title override; an empty string returns to the dynamic title. */
    setCustomTitle (title: string): void {
        const hadCustomTitle = !!this.customTitle
        this.customTitle = title
        if (!hadCustomTitle && title) {
            this.customTitleVisible = true
        }
        this.titleChange.next(this.displayTitle)
        this.recoveryStateChangedHint.next()
    }

    /** Sets `customTitleVisible` and saves the change. */
    setCustomTitleVisible (visible: boolean): void {
        this.customTitleVisible = visible
        this.recoveryStateChangedHint.next()
    }

    /**
     * Sets visual progressbar on the tab
     *
     * @param  progress percentage between 0 and 100, `'indeterminate'`, or `null` to remove
     * @param  clearAfter milliseconds without an update after which the progressbar is removed, `null` to keep it
     */
    setProgress (progress: TabProgress, clearAfter: number|null = 5000): void {
        this.progressClearDelay = clearAfter
        this.progress.next(progress)
    }

    /**
     * Shows the activity marker on the tab header
     */
    displayActivity (): void {
        if (!this.hasActivity) {
            this.hasActivity = true
            this.activity.next(true)
        }
    }

    /**
     * Removes the activity marker from the tab header
     */
    clearActivity (): void {
        if (this.hasActivity) {
            this.hasActivity = false
            this.activity.next(false)
        }
    }

    /**
     * Override this and implement a {@link TabRecoveryProvider} to enable recovery
     * for your custom tab
     *
     * @return JSON serializable tab state representation
     *         for your {@link TabRecoveryProvider} to parse
     */
    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken|null> { // eslint-disable-line @typescript-eslint/no-unused-vars
        return null
    }

    /**
     * Gets the tab ready to move to another window (docs/tabs-across-windows.md). The default
     * recreates it there from its recovery token, which suits tabs without sessions; tabs with
     * sessions override this to hand them over live, or return `null` (or throw, with the reason
     * as the message) when they can't move
     */
    async prepareTransfer (): Promise<TabTransfer|null> {
        const token = await this.getRecoveryToken({ includeState: true })
        if (!token) {
            return null
        }
        return {
            token,
            commit: async () => undefined,
            cancel: async () => undefined,
        }
    }

    /**
     * Override this to enable task completion notifications for the tab
     */
    async getCurrentProcess (): Promise<BaseTabProcess|null> {
        return null
    }

    /**
     * Return false to prevent the tab from being closed, or `'confirmed'` once your own prompt
     * has asked the user, so they aren't asked again. `context` is shared by the tabs of one
     * window or split close
     */
    async canClose (_context?: TabCloseContext): Promise<TabCloseResult> {
        return true
    }

    /** Notifies the tab that it gained focus. */
    emitFocused (): void {
        this.focused.next()
    }

    /** Notifies the tab that it lost focus. */
    emitBlurred (): void {
        this.blurred.next()
    }

    /** @hidden */
    emitVisibility (visibility: boolean): void {
        this.visibility.next(visibility)
    }

    /** Current progress, reactive in Solid computations through {@link progress$} consumers */
    get currentProgress (): TabProgress {
        return this.progress.value
    }

    /**
     * The element hosting this tab's view, or `null` before the tab was
     * first inserted somewhere (views are created lazily).
     */
    get hostElement (): HTMLElement|null {
        return this._hostView?.element ?? null
    }

    /**
     * Renders the view if needed and moves its host element into
     * `container` (a tab body or a split tab). Runs `onInit()` before the
     * first render and `ngAfterViewInit()` once the host is in the container,
     * as Angular did when the component was first attached.
     */
    insertIntoContainer (container: HTMLElement): HTMLElement {
        let created = false
        if (!this._hostView) {
            const type = this.constructor as typeof BaseTabComponent
            void this.ngOnInit()
            this._hostView = createTabHostView(this, type.view, type.hostTag, this.injector)
            created = true
        }
        const element = this._hostView.element
        if (element.parentElement !== container) {
            container.appendChild(element)
        }
        this.viewContainer = container
        if (created) {
            (this as any).ngAfterViewInit?.()
        }
        return element
    }

    /** Detaches the host element without destroying the view */
    removeFromContainer (): void {
        if (!this.viewContainer || !this._hostView) {
            return
        }
        if (this._hostView.element.parentElement === this.viewContainer) {
            this._hostView.element.remove()
        }
        this.viewContainer = undefined
    }

    /** The outermost tab containing this one, or null for a top-level tab. */
    get topmostParent (): BaseTabComponent|null {
        let parent = this.parent
        while (parent?.parent) {
            parent = parent.parent
        }
        return parent
    }

    /**
     * Called before the tab is closed
     */
    destroy (skipDestroyedEvent = false): void {
        if (this._destroyCalled) {
            return
        }
        this._destroyCalled = true
        this.focused.complete()
        this.blurred.complete()
        this.titleChange.complete()
        this.progress.complete()
        this.activity.complete()
        this.recoveryStateChangedHint.complete()
        if (!skipDestroyedEvent) {
            this.destroyed.next()
        }
        this.destroyed.complete()
    }

    /**
     * Called by {@link TabsService} once {@link destroyed$} fires: disposes the view.
     * Override to clean up, and call `super.onDestroy()`.
     */
    onDestroy (): void {
        this.destroy()
        super.onDestroy()
        this._hostView?.dispose()
        this._hostView = null
        this.viewContainer = undefined
    }
}
