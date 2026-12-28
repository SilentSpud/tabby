import { AsyncSubject, Observable, Subject, merge, take, auditTime, debounce, interval, takeUntil } from 'rxjs'
import colors from 'ansi-colors'
import {
    AppService, ConfigService, BaseTabComponent, HostAppService, HotkeysService, NotificationsService, Platform,
    LogService, Logger, SplitTabComponent, SubscriptionContainer, MenuItemOptions, PlatformService, HostWindowService,
    ResettableTimeout, TranslateService, ThemesService, FullyDefined, CommandLocation, CommandService, Injectable,
    Injector, Version, stringToBytes, bytesEqual, bytesToString, ModalService, showConfirmModal, RecoveryToken, TabTransfer,
} from 'tabby-core'

import { BaseSession } from '../session'
import { TerminalNotification } from '../middleware/oscProcessing'
import { Frontend } from '../frontends/frontend'
import { OutputBacklog } from '../frontends/flowControl'
import { XTermFrontend, XTermWebGLFrontend } from '../frontends/xtermFrontend'
import { shouldUseWebGL } from '../frontends/webglSupport'
import { ResizeEvent, BaseTerminalProfile } from './interfaces'
import { TerminalDecorator } from './decorator'
import { MultifocusService } from '../services/multifocus.service'
import { getTerminalBackgroundColor } from '../helpers'
import { TerminalSpinner } from '../spinner'
import { ClipboardWriteAnswer, ClipboardWriteGate, clipboardPreview } from '../clipboardWrite'
import { BaseTerminalTabView } from '../components/baseTerminalTab.view'
import { StaleConfig } from '../tab/staleConfig'
import { hotkeyInput, isInputHotkey } from '../tab/terminalHotkeys'
import { REPORTED_PROGRESS_TIMEOUT, ReportedProgress, outputProgress } from '../tab/terminalProgress'
import { ClosableNotifications } from '../tab/terminalNotifications'
import { TerminalMouse } from '../tab/terminalMouse'
import { TerminalBell } from '../tab/terminalBell'
import { pasteForTarget, preparePaste } from '../tab/paste'

const INACTIVE_TAB_UNLOAD_DELAY = 1000 * 30
const OSC_FOCUS_IN = stringToBytes('\x1b[I')
const OSC_FOCUS_OUT = stringToBytes('\x1b[O')

/** Startup timing marks read by the perf probe (frontend/src/perfProbe.ts) */
let firstOutputMarked = false
function markOnce (name: string): void {
    if (typeof performance !== 'undefined' && !performance.getEntriesByName(name, 'mark').length) {
        performance.mark(name)
    }
}

/** Angular's `ElementRef` shape, kept for code that reads `tab.element.nativeElement` / `tab.content.nativeElement` */
export interface ElementRefLike<T extends HTMLElement = HTMLElement> {
    readonly nativeElement: T
}

/**
 * A class to base your custom terminal tabs on.
 *
 * A plain tab class (CONTRACTS.md 3.6): state and logic live here, the DOM is
 * rendered by {@link BaseTerminalTabView} (`static view`). Subclasses that add
 * UI (a toolbar, side panels) set their own `static view`, which wraps
 * `<BaseTerminalTabView tab={props.tab}>…</BaseTerminalTabView>`.
 *
 * Fields the view shows (`showSearchPanel`, `pinToolbar`, `revealToolbar`,
 * `backgroundColor`, `frontendIsReady`, `zoom`, `liveSession`) are reactive.
 * `enableToolbar` and `session` stay plain fields so that subclasses can
 * redeclare them: set `enableToolbar` before the first render (a field
 * initializer or `onInit()`), and read the session reactively through
 * {@link liveSession} (its `open` is reactive too, see {@link BaseSession}).
 */
@Injectable()
export class BaseTerminalTabComponent<P extends BaseTerminalProfile> extends BaseTabComponent {
    static view = BaseTerminalTabView
    static hostTag = 'terminal-tab'

    session: BaseSession|null = null
    savedState?: any
    savedStateIsLive = false

    /** Whether the tab shows a toolbar (subclasses set this before the first render) */
    enableToolbar = false

    frontend?: Frontend

    /**
     * The element the frontend renders into, set by the view (was an Angular
     * `@ViewChild('content')`).
     */
    content?: ElementRefLike

    frontendReady = new Subject<void>()
    size: ResizeEvent

    profile: FullyDefined<P>

    /**
     * Enables normal passthrough from session output to terminal input
     */
    enablePassthrough = true

    /**
     * Disables display of dynamic window/tab title provided by the shell
     */
    disableDynamicTitle = false

    alternateScreenActive = false

    // Deps start
    config: ConfigService
    protected app: AppService
    protected hostApp: HostAppService
    protected hotkeys: HotkeysService
    protected platform: PlatformService
    protected notifications: NotificationsService
    protected log: LogService
    protected decorators: TerminalDecorator[] = []
    protected hostWindow: HostWindowService
    protected translate: TranslateService
    protected multifocus: MultifocusService
    protected themes: ThemesService
    protected commands: CommandService
    // Deps end

    /** Version signal behind the reactive view state */
    protected viewState = new Version('terminal-tab')

    protected logger: Logger
    protected output = new Subject<string>()
    protected binaryOutput = new Subject<Uint8Array>()
    protected sessionChanged = new Subject<BaseSession|null>()
    protected recentInputs = ''
    private bell: TerminalBell
    private staleConfig = new StaleConfig(() => this.configure(), () => this.visibility.value)
    private mouse: TerminalMouse
    private reportedProgress = new ReportedProgress()
    private closableNotifications = new ClosableNotifications()
    /** Decides on OSC 52 clipboard writes (`terminal.clipboardWrite`) */
    private clipboardWriteGate = new ClipboardWriteGate({
        mode: () => this.config.store.terminal.clipboardWrite,
        allowedHosts: () => this.config.store.terminal.clipboardWriteAllowedHosts ?? [],
        rememberHost: host => {
            this.config.store.terminal.clipboardWriteAllowedHosts = [...this.config.store.terminal.clipboardWriteAllowedHosts ?? [], host]
            this.config.save()
        },
        ask: (text, host) => this.askClipboardWrite(text, host),
    })
    private termContainerSubscriptions = new SubscriptionContainer()
    private sessionHandlers = new SubscriptionContainer()
    private searchFocusRequested = new Subject<string>()
    private viewAttached = false
    private startRequested = new AsyncSubject<void>()
    private spinner = new TerminalSpinner(x => {
        try {
            if (!this.frontend) {
                return
            }
            this.writeRaw(x)
        } catch {
            this.spinner.stop()
        }
    })

    private spinnerActive = false
    private spinnerPaused = false
    private toolbarRevealTimeout = new ResettableTimeout(() => {
        this.revealToolbar = false
    }, 1000)

    private frontendWriteLock = Promise.resolve()
    private outputBacklog: OutputBacklog|null = null

    private _zoom = 0
    private _showSearchPanel = false
    private _backgroundColor: string|null = null
    private _pinToolbar = false
    private _revealToolbar = false
    private _frontendIsReady = false

    /** Font zoom steps relative to the configured size, 0 when unzoomed. */
    get zoom (): number { this.viewState.track(); return this._zoom }
    set zoom (value: number) { this._zoom = value; this.viewState.bump() }

    /** Whether the search panel is open. */
    get showSearchPanel (): boolean { this.viewState.track(); return this._showSearchPanel }
    set showSearchPanel (value: boolean) { this._showSearchPanel = value; this.viewState.bump() }

    /** @hidden */
    get backgroundColor (): string|null { this.viewState.track(); return this._backgroundColor }
    set backgroundColor (value: string|null) {
        if (value !== this._backgroundColor) {
            this._backgroundColor = value
            this.viewState.bump()
        }
    }

    /** @hidden */
    get pinToolbar (): boolean { this.viewState.track(); return this._pinToolbar }
    set pinToolbar (value: boolean) { this._pinToolbar = value; this.viewState.bump() }

    /** @hidden */
    get revealToolbar (): boolean { this.viewState.track(); return this._revealToolbar }
    set revealToolbar (value: boolean) { this._revealToolbar = value; this.viewState.bump() }

    /** @hidden */
    get frontendIsReady (): boolean { this.viewState.track(); return this._frontendIsReady }
    set frontendIsReady (value: boolean) { this._frontendIsReady = value; this.viewState.bump() }

    /** The current {@link session}, reactive in Solid computations */
    get liveSession (): BaseSession|null { this.viewState.track(); return this.session }

    /** Input produced by the terminal itself (typing, terminal reports). Throws before {@link onInit} has created the frontend. */
    get input$ (): Observable<Uint8Array> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }
        return this.frontend.input$
    }

    /** Text the session sends to the terminal, emitted only while {@link enablePassthrough} is true. */
    get output$ (): Observable<string> { return this.output }
    /** The same output as {@link output$}, as bytes. */
    get binaryOutput$ (): Observable<Uint8Array> { return this.binaryOutput }

    /** Terminal size changes; replays the latest one. Throws before the frontend exists. */
    get resize$ (): Observable<ResizeEvent> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }
        return this.frontend.resize$
    }

    /** Whether a full-screen program holds the alternate screen; emits the current value on subscribe. Throws before the frontend exists. */
    get alternateScreenActive$ (): Observable<boolean> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }
        return this.frontend.alternateScreenActive$
    }

    /** Emits once, when the terminal first reports its size, then completes. */
    get frontendReady$ (): Observable<void> { return this.frontendReady }

    /** Emits the new session, or null, on each {@link setSession}. */
    get sessionChanged$ (): Observable<BaseSession|null> { return this.sessionChanged }

    /**
     * Fires when the search panel should take focus, with the text to prefill
     * (the current selection, may be empty).
     * @hidden
     */
    get searchFocusRequested$ (): Observable<string> { return this.searchFocusRequested }

    /**
     * The tab's host element as an `ElementRef`-like object (was the
     * component's injected `ElementRef`). Throws before the first render.
     */
    get element (): ElementRefLike {
        const tab = this
        return {
            get nativeElement (): HTMLElement {
                const host = tab.hostElement
                if (!host) {
                    throw new Error('The terminal tab has not been rendered yet')
                }
                return host
            },
        }
    }

    /** Was `@HostBinding('class.with-title-inset')`; reactive through the config store */
    get hasTitleInset (): boolean {
        return this.hostApp.platform === Platform.macOS && this.config.store.appearance.tabsLocation !== 'top' && this.config.store.appearance.frame === 'thin'
    }

    constructor (injector: Injector) {
        super(injector)

        this.config = injector.get(ConfigService)
        this.app = injector.get(AppService)
        this.hostApp = injector.get(HostAppService)
        this.hotkeys = injector.get(HotkeysService)
        this.platform = injector.get(PlatformService)
        this.notifications = injector.get(NotificationsService)
        this.log = injector.get(LogService)
        this.decorators = injector.getAll(TerminalDecorator)
        this.hostWindow = injector.get(HostWindowService)
        this.translate = injector.get(TranslateService)
        this.multifocus = injector.get(MultifocusService)
        this.themes = injector.get(ThemesService)
        this.commands = injector.get(CommandService)

        this.logger = this.log.create('baseTerminalTab')
        this.setTitle(this.translate.instant('Terminal'))

        this.subscribeUntilDestroyed(this.hotkeys.unfilteredHotkey$, async hotkey => {
            // hotkey$ (and so terminal:search) is muted while an input has focus - e.g. the search box itself
            if (hotkey === 'search' && this.hasFocus && document.querySelector('input:focus')) {
                this.showSearch()
            }
        })

        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, async hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'ctrl-c':
                    if (this.frontend?.getSelection()) {
                        this.frontend.copySelection()
                        this.frontend.clearSelection()
                        this.notifications.notice(this.translate.instant('Copied'))
                    } else {
                        this.sendUserInput('\x03')
                    }
                    break
                case 'scroll-up':
                    this.frontend?.scrollLines(-1)
                    break
                case 'scroll-down':
                    this.frontend?.scrollLines(1)
                    break
                default:
                    if (isInputHotkey(hotkey)) {
                        const input = hotkeyInput(hotkey, this.hostApp.platform, this.hostApp.configPlatform)
                        if (input !== undefined) {
                            this.sendUserInput(input)
                        }
                    }
            }
        })

        this.bell = new TerminalBell(this.config, this.hostWindow)
        this.mouse = new TerminalMouse({
            config: this.config,
            cancelMultifocus: () => this.multifocus.cancel(),
            paste: () => this.paste(),
            rightMouseDown: event => this.handleRightMouseDown(event),
            rightMouseUp: event => this.handleRightMouseUp(event),
            sendInput: data => this.sendInput(data),
        })
    }

    /**
     * Runs before the first render, after the tab's inputs (`profile`, ...)
     * are assigned. Creates the frontend; it is attached to the DOM once the
     * view calls `attachView`.
     */
    onInit (): void {
        this.pinToolbar = this.enableToolbar && (window.localStorage.pinTerminalToolbar ?? 'true') === 'true'

        this.focused$.subscribe(() => {
            this.staleConfig.shown()
            this.frontend?.focus()
            this.frontend?.programStatusSeen()
        })

        const configChanged = () => this.staleConfig.changed()
        this.subscribeUntilDestroyed(this.platform.themeChanged$, configChanged)
        this.subscribeUntilDestroyed(this.themes.themeChanged$, configChanged)
        this.subscribeUntilDestroyed(this.config.changed$, configChanged)
        this.subscribeUntilDestroyed(this.visibility$, visible => {
            if (visible) {
                this.staleConfig.shown()
            }
        })

        const cls: new (..._) => Frontend = shouldUseWebGL(
            this.config.store.terminal.frontend,
            this.config.store.hacks.disableGPU,
        ) ? XTermWebGLFrontend : XTermFrontend
        this.frontend = new cls(this.injector)

        this.frontendReady$.pipe(take(1)).subscribe(() => {
            this.onFrontendReady()
        })

        this.frontend.resize$.pipe(take(1)).subscribe(async ({ columns, rows }) => {
            this.size = { columns, rows }
            this.frontendReady.next()
            this.frontendReady.complete()

            this.config.enabledServices(this.decorators).forEach(decorator => {
                try {
                    decorator.attach(this)
                } catch (e) {
                    this.logger.warn('Decorator attach() throws', e)
                }
            })

            setTimeout(() => {
                // Send the *current* size, not the one captured when the frontend
                // first reported: if the layout settles to a different size while
                // the session is still connecting, the captured value would arrive
                // last and revert the pty to a stale geometry, permanently
                // desyncing the shell's idea of the terminal size (#11759).
                if (this.session) {
                    this.session.resize(this.size.columns, this.size.rows)
                }
            }, 1000)

            this.session?.releaseInitialDataBuffer()
            this.sessionChanged$.subscribe(() => {
                this.session?.releaseInitialDataBuffer()
            })
        })

        this.alternateScreenActive$.subscribe(x => {
            this.alternateScreenActive = x
        })

        this.attachTermContainerHandlers()

        this.configure()

        setTimeout(() => {
            this.binaryOutput$.subscribe(() => {
                this.displayActivity()
            })
        }, 1000)

        this.frontend.programStatus$.subscribe(status => {
            this.status = status
            // A tab in front has been seen as soon as its work is done
            if (status?.state === 'done' && this.hasFocus) {
                this.frontend?.programStatusSeen()
            }
        })

        this.frontend.bell$.subscribe(() => {
            this.bell.ring(() => this.frontend?.visualBell())
            if (!this.hasFocus) {
                this.displayActivity()
            }
        })

        this.frontend.focus()

        this.blurred$.subscribe(() => {
            this.multifocus.cancel(this)
        })

        this.visibility$
            .pipe(
                debounce(visibility => interval(visibility ? 0 : INACTIVE_TAB_UNLOAD_DELAY)),
                // The pending 30 s timer would otherwise keep a closed tab (and its xterm
                // buffer) alive until it fires
                takeUntil(this.destroyed$),
            )
            .subscribe(visibility => {
                if (!(this.frontend instanceof XTermFrontend)) {
                    return
                }
                if (visibility) {
                    this.frontend.reactivate()
                } else {
                    this.frontend.deactivate()
                    if (this.config.store.terminal.unloadHiddenTabs) {
                        this.frontend.unload()
                    }
                }
            })
    }

    /**
     * Called by the view once its DOM is in the document: attaches the frontend to
     * `content` now if the tab has focus or {@link startInBackground} was called, else on its first focus.
     * @hidden
     */
    attachView (content: HTMLElement): void {
        this.content = { nativeElement: content }
        if (this.viewAttached) {
            return
        }
        this.viewAttached = true
        const attach = async () => {
            if (!this.frontend || !this.content) {
                return
            }
            await this.frontend.attach(this.content.nativeElement, this.profile)
            this.frontend?.configure(this.profile)
        }
        if (this.hasFocus) {
            attach()
        } else {
            merge(this.focused$, this.startRequested).pipe(take(1)).subscribe(() => attach())
        }
    }

    /**
     * Starts the terminal, and so its session, without waiting for the tab to be shown: a
     * background tab otherwise connects on its first focus
     */
    startInBackground (): void {
        this.startRequested.next()
        this.startRequested.complete()
    }

    /** Terminal tabs stay put unless their type moves its session live ({@link prepareLiveTransfer}) */
    async prepareTransfer (): Promise<TabTransfer|null> {
        return null
    }

    /**
     * Moves this terminal to another window without restarting it: holds the session's output,
     * serializes the screen once everything before the hold was rendered, and lets the other
     * window replay the rest. `extend` adds what the tab's recovery provider needs to adopt the
     * session there
     */
    protected async prepareLiveTransfer (extend?: (token: RecoveryToken) => void|Promise<void>): Promise<TabTransfer> {
        const session = this.session
        if (!session?.open) {
            throw new Error(this.translate.instant('The session is not running'))
        }
        await session.hold()
        try {
            let savedState: string|null
            if (this.frontendIsReady && this.frontend) {
                await this.frontend.waitForWrites()
                savedState = this.frontend.saveState({ live: true })
            } else {
                savedState = session.peekUnshownOutput()
            }
            const token = await this.getRecoveryToken({ includeState: true, includeHistory: false }) as RecoveryToken
            token.savedState = savedState
            token.liveTransfer = true
            await extend?.(token)
            return {
                token,
                commit: async () => session.release(),
                cancel: async () => session.resume(),
            }
        } catch (error) {
            await session.resume().catch(() => null)
            throw error
        }
    }

    /** Runs once the terminal can be written to: restores saved state. Subclasses start their session here and must call super. */
    protected onFrontendReady (): void {
        this.frontendIsReady = true
        markOnce('tabby:first-terminal-ready')
        if (this.savedState) {
            this.frontend!.restoreState(this.savedState)
            if (!this.savedStateIsLive) {
                this.frontend!.write('\r\n\r\n')
                this.frontend!.write(colors.bgWhite.black(' * ') + colors.bgBlackBright.white(' History restored '))
                this.frontend!.write('\r\n\r\n')
            }
        }

        this.input$.subscribe(data => {
            this.recentInputs += bytesToString(data)
            this.recentInputs = this.recentInputs.substring(this.recentInputs.length - 32)
        })
    }

    /** The context menu of this terminal, assembled from the registered commands. */
    async buildContextMenu (): Promise<MenuItemOptions[]> {
        return this.commands.buildContextMenu([{ tab: this }], CommandLocation.TabBodyMenu)
    }

    /**
     * Feeds input into this tab's session only
     */
    sendInput (data: string|Uint8Array): void {
        if (typeof data === 'string') {
            data = stringToBytes(data)
        }
        this.session?.feedFromTerminal(data)
        if (this.config.store.terminal.scrollOnInput && !bytesEqual(data, OSC_FOCUS_IN) && !bytesEqual(data, OSC_FOCUS_OUT)) {
            this.frontend?.scrollToBottom()
        }
    }

    /**
     * Feeds input the user typed into this tab, which in broadcast mode also goes to every broadcast target
     */
    sendUserInput (data: string|Uint8Array): void {
        if (typeof data === 'string') {
            data = stringToBytes(data)
        }
        // Focus reports describe this terminal's own state, not something typed
        const focusReport = bytesEqual(data, OSC_FOCUS_IN) || bytesEqual(data, OSC_FOCUS_OUT)
        for (const tab of focusReport ? [this] : this.multifocus.getInputTargets(this)) {
            tab.sendInput(data)
        }
    }

    /**
     * Feeds input into the terminal frontend
     */
    async write (data: string): Promise<void> {
        this.frontendWriteLock = this.frontendWriteLock.then(() =>
            this.withSpinnerPaused(() => this.writeRaw(data)))
        await this.frontendWriteLock
    }

    /** Writes to the frontend immediately, bypassing the write queue and the spinner pause; prefer {@link write}. */
    protected async writeRaw (data: string): Promise<void> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }

        if (this.config.store.terminal.detectProgress && this.reportedProgress.detectingFromOutput) {
            const progress = outputProgress(data, this.alternateScreenActive)
            if (progress !== undefined) {
                this.setProgress(progress)
            }
        }

        await this.frontend.write(data)
        if (!firstOutputMarked) {
            firstOutputMarked = true
            markOnce('tabby:first-terminal-output')
        }
    }

    /** Pastes the clipboard into this tab, and in broadcast mode into every broadcast target */
    async paste (): Promise<void> {
        const targets = this.multifocus.getInputTargets(this)
        const sessions = targets.map(tab => tab.session)
        const terminal = this.config.store.terminal
        const { data, multiline, warnMultiline } = preparePaste(await this.platform.readClipboard(), {
            replaceNewlinesWithSpaces: terminal.replaceNewlinesWithSpacesOnPaste,
            trimWhitespace: terminal.trimWhitespaceOnPaste,
            warnOnMultiline: terminal.warnOnMultilinePaste,
        })
        // A broadcast paste always asks: a password copied for one host would otherwise reach every target
        const broadcast = targets.length > 1
        if (broadcast || warnMultiline && targets.some(tab => !tab.alternateScreenActive)) {
            const count = targets.length
            let message = this.translate.instant('Paste multiple lines?')
            if (broadcast) {
                message = multiline
                    ? this.translate.instant('Paste multiple lines into {count} tabs?', { count })
                    : this.translate.instant('Paste into {count} tabs?', { count })
            }
            const result = (await this.platform.showMessageBox(
                {
                    type: 'warning',
                    detail: data.slice(0, 1000),
                    message,
                    buttons: [
                        this.translate.instant('Paste'),
                        this.translate.instant('Cancel'),
                    ],
                    defaultId: 0,
                    cancelId: 1,
                },
            )).response
            if (result === 1) {
                return
            }
        }

        // The broadcast set or a session may have changed while the clipboard or the user was awaited
        const current = this.multifocus.getInputTargets(this)
        if (current.length !== targets.length || targets.some((tab, i) => current[i] !== tab || tab.session !== sessions[i])) {
            return
        }

        for (const tab of targets) {
            tab.sendInput(pasteForTarget(data, {
                alternateScreen: tab.alternateScreenActive,
                trimWhitespace: terminal.trimWhitespaceOnPaste,
                warnMultiline,
                bracketed: terminal.bracketedPaste && !!tab.frontend?.supportsBracketedPaste(),
            }))
        }
    }

    /**
     * Applies the user settings to the terminal
     */
    configure (): void {
        this.staleConfig.configured(!!this.frontend)
        this.frontend?.configure(this.profile)

        this.backgroundColor = getTerminalBackgroundColor(this.config, this.themes, this.profile.terminalColorScheme)
    }

    /** Enlarges the font by one step. */
    zoomIn (): void {
        this.zoom++
        this.frontend?.setZoom(this.zoom)
    }

    /** Shrinks the font by one step. */
    zoomOut (): void {
        this.zoom--
        this.frontend?.setZoom(this.zoom)
    }

    /** Returns to the configured font size. */
    resetZoom (): void {
        this.zoom = 0
        this.frontend?.setZoom(this.zoom)
    }

    /** Opens the search panel, prefilled with the current selection. */
    showSearch (): void {
        this.showSearchPanel = true
        const selectedText = (this.frontend?.getSelection() ?? '').trim()
        // The panel may not exist yet: it reads the request when it mounts
        this.pendingSearchText = selectedText
        this.searchFocusRequested.next(selectedText)
    }

    /**
     * Text to prefill when the search panel mounts, consumed by the panel.
     * @hidden
     */
    pendingSearchText: string|null = null

    /** Closes the search panel and clears the search highlights. */
    hideSearch (): void {
        this.showSearchPanel = false
        this.frontend?.cancelSearch()
    }

    /** Copies the session's working directory to the clipboard, or shows an error if the shell does not report one. */
    async copyCurrentPath (): Promise<void> {
        let cwd: string|null = null
        if (this.session?.supportsWorkingDirectory()) {
            cwd = await this.session.getWorkingDirectory()
        }
        if (cwd) {
            this.platform.setClipboard({ text: cwd })
            this.notifications.notice(this.translate.instant('Copied'))
        } else {
            this.notifications.error(this.translate.instant('Shell does not support current path detection'))
        }
    }

    /** @hidden */
    onDestroy (): void {
        super.onDestroy()
        this.stopSpinner()
    }

    async destroy (): Promise<void> {
        if (this.content) {
            this.frontend?.detach(this.content.nativeElement)
        }
        this.frontend?.destroy()
        this.frontend = undefined
        this.content?.nativeElement.remove()
        this.detachTermContainerHandlers()
        this.config.enabledServices(this.decorators).forEach(decorator => {
            try {
                decorator.detach(this)
            } catch (e) {
                this.logger.warn('Decorator attach() throws', e)
            }
        })
        this.output.complete()
        this.binaryOutput.complete()
        this.frontendReady.complete()
        this.searchFocusRequested.complete()

        super.destroy()
        if (this.session?.open) {
            await this.session.destroy()
        }
    }

    /** Drops the frontend subscriptions made by {@link attachTermContainerHandlers}. */
    protected detachTermContainerHandlers (): void {
        this.termContainerSubscriptions.cancelAll()
    }

    private rightMouseDownTime = 0

    /** Opens the context menu on press when `terminal.rightClick` is `menu`. */
    protected async handleRightMouseDown (event: MouseEvent): Promise<void> {
        event.preventDefault()
        event.stopPropagation()
        this.rightMouseDownTime = Date.now()
        if (this.config.store.terminal.rightClick === 'menu') {
            this.platform.popupContextMenu(await this.buildContextMenu(), event)
        }
    }

    /** With `rightClick` set to `paste` or `clipboard`: a short click pastes (or copies the selection), a hold of 250 ms or more opens the menu. */
    protected async handleRightMouseUp (event: MouseEvent): Promise<void> {
        event.preventDefault()
        event.stopPropagation()
        if (this.config.store.terminal.rightClick === 'paste'
            || this.config.store.terminal.rightClick === 'clipboard') {
            const duration = Date.now() - this.rightMouseDownTime
            if (duration < 250) {
                // A right click doesn't fire the `click` event that normally focuses a
                // terminal pane, so activate/focus this pane before pasting: the
                // clipboard text should land in the prompt under the cursor (and
                // subsequent keystrokes should go there) without a prior click.
                if (this.parent instanceof SplitTabComponent && !this.parent._allFocusMode && this.parent.getFocusedTab() !== this) {
                    this.parent.focus(this)
                } else {
                    this.frontend?.focus()
                }
                if (this.config.store.terminal.rightClick === 'paste') {
                    this.paste()
                } else if (this.config.store.terminal.rightClick === 'clipboard') {
                    if (this.frontend?.getSelection()) {
                        this.frontend.copySelection()
                        this.frontend.clearSelection()
                    } else {
                        this.paste()
                    }
                }
            } else {
                this.platform.popupContextMenu(await this.buildContextMenu(), event)
            }
        }
    }

    /** Subscribes to the frontend's title, mouse, input and resize events, replacing earlier subscriptions. */
    protected attachTermContainerHandlers (): void {
        this.detachTermContainerHandlers()

        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }

        const maybeConfigure = () => {
            if (this.hasFocus) {
                setTimeout(() => this.configure(), 250)
            }
        }

        this.termContainerSubscriptions.subscribe(this.frontend.title$, title => {
            if (!this.disableDynamicTitle) {
                this.setTitle(title)
            }
        })

        this.termContainerSubscriptions.subscribe(this.focused$, () => this.frontend && (this.frontend.enableResizing = true))
        this.termContainerSubscriptions.subscribe(this.blurred$, () => this.frontend && (this.frontend.enableResizing = false))

        const frontend = this.frontend
        this.termContainerSubscriptions.subscribe(frontend.mouseEvent$, event => this.mouse.handle(event, frontend))

        this.termContainerSubscriptions.subscribe(this.frontend.input$, data => {
            this.sendUserInput(data)
        })

        this.termContainerSubscriptions.subscribe(this.frontend.resize$.pipe(auditTime(100)), ({ columns, rows }) => {
            this.logger.debug(`Resizing to ${columns}x${rows}`)
            this.size = { columns, rows }
            if (this.session?.open) {
                this.session.resize(columns, rows)
            }
        })

        this.termContainerSubscriptions.subscribe(this.platform.displayMetricsChanged$, maybeConfigure)
        this.termContainerSubscriptions.subscribe(this.hostWindow.windowMoved$, maybeConfigure)
    }

    /**
     * Attaches `session` to this tab, detaching the previous one without destroying it; null only detaches.
     * `destroyOnSessionClose` closes the tab when the session closes, whatever the profile says.
     */
    setSession (session: BaseSession|null, destroyOnSessionClose = false): void {
        if (session) {
            if (this.session) {
                this.setSession(null)
            }
            this.detachSessionHandlers()
            this.session = session
            this.attachSessionHandlers(destroyOnSessionClose)
        } else {
            this.detachSessionHandlers()
            this.session = null
        }
        this.viewState.bump()
        this.sessionChanged.next(session)
    }

    /** Reveals the unpinned toolbar and keeps it shown until {@link hideToolbar}. */
    showToolbar (): void {
        this.revealToolbar = true
        this.toolbarRevealTimeout.clear()
    }

    /** Hides the revealed toolbar after a one second delay. */
    hideToolbar (): void {
        this.toolbarRevealTimeout.set()
    }

    /** Pins or unpins the toolbar and remembers the choice for new tabs. */
    togglePinToolbar (): void {
        this.pinToolbar = !this.pinToolbar
        window.localStorage.pinTerminalToolbar = this.pinToolbar
    }

    /** Subscribes for as long as the current session is attached; use it for anything that listens to {@link session}. */
    protected attachSessionHandler <T> (observable: Observable<T>, handler: (v: T) => void): void {
        this.sessionHandlers.subscribe(observable, handler)
    }

    /** Wires the current session's output, close and OSC events to the tab. Override to add handlers, calling super first. */
    protected attachSessionHandlers (destroyOnSessionClose = false): void {
        if (!this.session) {
            throw new Error('Session not set')
        }

        const session = this.session
        const backlog = new OutputBacklog(on => session.setTerminalBackpressure(on))
        this.outputBacklog = backlog
        this.attachSessionHandler(this.session.output$, data => {
            if (this.enablePassthrough) {
                this.output.next(data)
                backlog.track(data.length, this.write(data))
            }
        })

        this.attachSessionHandler(this.session.binaryOutput$, data => {
            if (this.enablePassthrough) {
                this.binaryOutput.next(data)
            }
        })

        this.attachSessionHandler(this.session.closed$, () => {
            this.onSessionClosed(destroyOnSessionClose)
        })

        this.attachSessionHandler(this.session.destroyed$, () => {
            this.onSessionDestroyed()
        })

        this.clipboardWriteGate.reset()
        this.attachSessionHandler(this.session.oscProcessor.copyRequested$, async content => {
            if (await this.clipboardWriteGate.request(content, this.getClipboardWriteHost())) {
                this.platform.setClipboard({ text: content })
                this.notifications.notice(this.translate.instant('Copied'))
            }
        })

        this.attachSessionHandler(this.session.oscProcessor.notificationRequested$, notification => {
            this.showTerminalNotification(notification)
        })

        this.attachSessionHandler(this.session.oscProcessor.notificationCloseRequested$, id => {
            this.closableNotifications.close(id)
        })

        this.attachSessionHandler(this.session.oscProcessor.progressReported$, progress => {
            this.reportedProgress.reported(progress)
            this.setProgress(progress && (progress.value ?? 'indeterminate'), REPORTED_PROGRESS_TIMEOUT)
        })
    }

    /**
     * The remote host a program setting the clipboard runs on, so that the user can allow it for
     * good (`terminal.clipboardWriteAllowedHosts`); null when there is none (a local shell)
     */
    protected getClipboardWriteHost (): string|null {
        return null
    }

    /** Asks whether the program running in this terminal may set the clipboard to `text` */
    protected async askClipboardWrite (text: string, host: string|null): Promise<ClipboardWriteAnswer> {
        const result = await showConfirmModal(this.injector.get(ModalService), {
            message: host
                ? this.translate.instant('A program in "{tab}" on {host} wants to copy this text to the clipboard:', { tab: this.title, host })
                : this.translate.instant('A program in "{tab}" wants to copy this text to the clipboard:', { tab: this.title }),
            detail: clipboardPreview(text),
            buttons: [
                this.translate.instant('Allow'),
                this.translate.instant('Deny'),
            ],
            defaultId: 1,
            cancelId: 1,
            checkboxLabel: host ? this.translate.instant('Always allow for this host') : undefined,
        })
        return { allow: result.response === 0, rememberHost: result.checkboxChecked }
    }

    /**
     * Shows a desktop notification requested by the program running in the terminal,
     * unless the user is already looking at this terminal.
     */
    protected showTerminalNotification (notification: TerminalNotification): void {
        const focused = this.hasFocus && document.hasFocus()
        const visible = this.visibility.value && !document.hidden
        if (!this.config.store.terminal.desktopNotifications || focused || notification.occasion === 'invisible' && visible) {
            return
        }
        this.displayActivity()

        if (typeof Notification === 'undefined') {
            return
        }

        const session = this.session
        const { id } = notification
        const shown = new Notification(notification.title ? notification.title : this.title, { body: notification.body })
        shown.addEventListener('click', () => {
            if (notification.focusOnClick) {
                this.hostWindow.bringToFront()
                const parent = this.app.getParentTab(this)
                this.app.selectTab(parent ?? this)
                parent?.focus(this)
            }
            if (notification.reportClick && session === this.session) {
                session?.oscProcessor.reportNotificationClick(id)
            }
        })

        if (id) {
            this.closableNotifications.add(id, shown)
        }
    }

    /**
     * Method called when session is closed.
     */
    protected onSessionClosed (destroyOnSessionClose = false): void {
        // Pinning only guards against manual close (see AppService.closeTab);
        // a shell exiting closes the tab normally per behaviorOnSessionEnd.
        if (destroyOnSessionClose || this.shouldTabBeDestroyedOnSessionClose()) {
            this.destroy()
        }
    }

    /**
     * Return true if tab should be destroyed on session closed.
     */
    protected shouldTabBeDestroyedOnSessionClose (): boolean {
        const behavior = this.profile.behaviorOnSessionEnd
        return behavior === 'close' || behavior === 'auto' && this.isSessionExplicitlyTerminated()
    }

    /**
     * Method called when session is destroyed. Set the session to null
     */
    protected onSessionDestroyed (): void {
        this.frontend?.programExited()
        this.setSession(null)
    }

    /** Cancels everything subscribed with {@link attachSessionHandler}. */
    protected detachSessionHandlers (): void {
        this.sessionHandlers.cancelAll()
        this.outputBacklog?.dispose()
        this.outputBacklog = null
    }

    /** Animates a spinner, with an optional label, in the terminal. Does nothing if one is already running. */
    protected startSpinner (text?: string): void {
        if (this.spinnerActive || this.spinnerPaused) {
            return
        }
        if (text) {
            this.spinner.text = text
        }
        this.spinnerActive = true
        this.spinner.start()
    }

    /** Stops and erases the spinner. */
    protected stopSpinner (): void {
        if (!this.spinnerActive) {
            return
        }
        this.spinner.stop(true)
        this.spinnerActive = false
    }

    /** Runs `work` with the spinner erased, so that its output does not collide with it. */
    protected async withSpinnerPaused (work: () => any): Promise<void> {
        this.spinnerPaused = true
        if (this.spinnerActive) {
            this.spinner.stop(true)
        }
        try {
            await work()
        } finally {
            this.spinnerPaused = false
            if (this.spinnerActive) {
                this.spinner.start()
            }
        }
    }

    /** Calls `cb` for this tab, or for every terminal pane in the broadcast group when its split is in broadcast mode. */
    forEachFocusedTerminalPane (cb: (tab: BaseTerminalTabComponent<any>) => void): void {
        if (this.parent && this.parent instanceof SplitTabComponent && this.parent._allFocusMode) {
            for (const tab of this.parent._broadcastPanes ?? this.parent.getAllTabs()) {
                if (tab instanceof BaseTerminalTabComponent) {
                    cb(tab)
                }
            }
        } else {
            cb(this)
        }
    }

    /**
     * Return true if the user explicitly exit the session
     */
    protected isSessionExplicitlyTerminated (): boolean {
        return false
    }
}
