import { Observable, Subject, filter, fromEvent, takeUntil } from 'rxjs'
import {
    ConfigService, Injector, deepEqual, getCSSFontFamily, getWindows10Build, HostAppService, HotkeysService, isWindowsBuild,
    Platform, PlatformService, TerminalColorScheme, ThemesService,
    WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_REFLOW_SUPPORTED,
    binaryStringToBytes, stringToBytes, hostInfo, TranslateService,
} from 'tabby-core'
import { Frontend, SaveStateOptions, SearchOptions, SearchState } from './frontend'
import { Terminal, ITheme, IWindowsPty } from '@xterm/xterm'
import { SerializeAddon } from '@xterm/addon-serialize'
import { BaseTerminalProfile } from '../api/interfaces'
import { getXtermBackgroundColor } from '../helpers'
import { installKeyboardHandling } from './xtermKeyboard'
import { XtermClipboard } from './xtermClipboard'
import { WebglRenderer } from './webglRenderer'
import { XtermAddons } from './xtermAddons'
import { canSnapshot, captureSnapshot, flattenString } from './xtermSnapshot'
import { OutputScanner } from './outputScanner'
import { FlowControl } from './flowControl'
import { PendingOutput, ReUnloadTimer, UnloadStats, UnloadedTerminal, measureGeometry, standInTerminal } from './xtermUnload'
import { initialXtermOptions, windowsPtyOptions, xtermConfigOptions, xtermFontSizeOptions, xtermTheme } from './xtermOptions'
import './xterm.css'

export type { UnloadStats } from './xtermUnload'

/** @hidden */
export class XTermFrontend extends Frontend {
    enableResizing = true
    /** Replaced when an unloaded tab loads again: see [[xtermReplaced$]] */
    xterm!: Terminal
    protected xtermCore: any
    protected enableWebGL = false
    private element?: HTMLElement
    private configuredFontSize = 0
    private configuredLinePadding = 0
    private zoom = 0
    private resizeHandler: () => void
    private configuredTheme: ITheme = {}
    private clipboard: XtermClipboard
    private addons: XtermAddons
    private renderer = new WebglRenderer({
        xterm: () => this.xterm,
        element: () => this.element,
        enabled: () => this.enableWebGL,
        canAttach: () => !this.unloaded,
        redraw: () => this.redraw(),
    })
    private opened = false
    /** attach() has finished */
    private attachReady = false
    private resizeObserver?: any
    private hostEventHandlers?: {
        wheel: (event: WheelEvent) => void
        dragOver: (event: Event) => void
        drop: (event: Event) => void
        mousedown: (event: Event) => void
        mouseup: (event: Event) => void
        rightButtonCapture: (event: Event) => void
        mousewheel: (event: Event) => void
        contextmenu: (event: Event) => void
    }

    private resizeTimeout?: ReturnType<typeof setTimeout>
    private resizeAnimationFrame?: number
    private resizePending = false
    private disposed = false
    /** Last `saveState()` result, `null` once the buffer may have changed */
    private savedStateCache: string|null = null
    private flowControl = new FlowControl(() => this.xterm)
    private writesInFlight = new Set<Promise<void>>()
    private unloaded?: UnloadedTerminal
    private reUnload = new ReUnloadTimer(() => this.unload())
    /** The family configure() last set */
    private fontFamily?: string
    /** Pending output is being replayed: its bells and titles were reported when it arrived */
    private replaying = false
    private profile?: BaseTerminalProfile
    private xtermReplaced = new Subject<Terminal>()
    /** @hidden */
    unloadStats: UnloadStats = { unloads: 0, loads: 0, lastUnloadMs: 0, lastLoadMs: 0, snapshotSize: 0 }
    private pinnedToBottom = true

    private configService: ConfigService
    private hotkeysService: HotkeysService
    private platformService: PlatformService
    private hostApp: HostAppService
    private themes: ThemesService

    // The frontend tests reach into these by name
    private get serializeAddon (): SerializeAddon { return this.addons.serialize }
    private get webGLAddon (): boolean { return this.renderer.attached }
    private get pendingRendererRecovery (): boolean { return this.renderer.recoveryPending }

    private isAttachActive (): boolean {
        return !this.disposed && this.opened
    }

    constructor (injector: Injector) {
        super(injector)
        this.configService = injector.get(ConfigService)
        this.hotkeysService = injector.get(HotkeysService)
        this.platformService = injector.get(PlatformService)
        this.hostApp = injector.get(HostAppService)
        this.themes = injector.get(ThemesService)
        this.addons = new XtermAddons(this.configService, injector.get(TranslateService))
        this.clipboard = new XtermClipboard(this.configService, this.platformService, {
            getSelection: () => this.getSelection(),
            getSelectionAsHTML: () => this.getSelectionAsHTML(),
            copySelection: () => this.copySelection(),
        })

        this.createTerminal()

        const doResize = () => {
            if (this.unloaded && this.unloaded.phase !== 'draining') {
                if (this.unloaded.phase === 'unloaded') {
                    this.resizeUnloaded()
                }
                return
            }
            try {
                if (this.xterm.element && getComputedStyle(this.xterm.element).getPropertyValue('height') !== 'auto') {
                    const savedPinned = this.pinnedToBottom
                    const savedViewportY = this.xterm.buffer.active.viewportY

                    this.addons.fit.fit()
                    // xterm only re-syncs the scroll area when cols/rows change, not cell size
                    this.xtermCore._viewport?.queueSync()

                    if (savedPinned) {
                        this.xtermCore._scrollToBottom()
                    } else {
                        // Restore the previous scroll position after fit
                        const maxScroll = this.xterm.buffer.active.baseY
                        const targetY = Math.min(savedViewportY, maxScroll)
                        this.xterm.scrollToLine(targetY)
                    }

                    // fitAddon.fit() resizes the renderer's drawing buffer,
                    // which blanks it synchronously, but xterm only repaints on
                    // the next animation frame — leaving one blank frame that
                    // reads as flicker during a window drag. Force the repaint
                    // now (after scrolling settles) to close that gap.
                    this.xtermCore._renderService?._renderRows(0, this.xterm.rows - 1)
                }
            } catch (e) {
                // tends to throw when element wasn't shown yet
                console.warn('Could not resize xterm', e)
            }
        }

        // Rate-limit reflows during a window drag. The window 'resize' event and
        // the ResizeObserver fire many times per frame; each reflow resizes the
        // renderer's drawing buffer and re-uploads the glyph atlas texture. At
        // full frame rate a fast drag issues reflows faster than the GPU can
        // finish one, so frames composite with the text not yet repainted —
        // visible as a flicker that only shows up when dragging quickly (slow
        // drags leave enough time between reflows). Capping the reflow rate and
        // always running a trailing fit keeps the final size correct without
        // outrunning the renderer. Tune RESIZE_MIN_INTERVAL if needed.
        const RESIZE_MIN_INTERVAL = 32
        let lastResize = 0
        const runResize = () => {
            this.resizeAnimationFrame = undefined
            this.resizePending = false
            if (!this.isAttachActive()) {
                return
            }
            lastResize = Date.now()
            doResize()
        }
        this.resizeHandler = () => {
            if (this.resizePending) {
                return
            }
            this.resizePending = true
            const wait = Math.max(0, RESIZE_MIN_INTERVAL - (Date.now() - lastResize))
            if (wait > 0) {
                this.resizeTimeout = setTimeout(() => {
                    this.resizeTimeout = undefined
                    this.resizeAnimationFrame = requestAnimationFrame(runResize)
                }, wait)
            } else {
                this.resizeAnimationFrame = requestAnimationFrame(runResize)
            }
        }

    }

    /** Windows: the ConPTY the session was spawned on, see [[setConpty]] */
    private conpty?: 'bundled'|'system'

    private windowsPty (): IWindowsPty|undefined {
        return hostInfo.platform === 'win32' ? windowsPtyOptions(
            this.conpty,
            this.configService.store.terminal.useConPTY && isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED),
            getWindows10Build(),
            WIN_BUILD_CONPTY_REFLOW_SUPPORTED,
        ) : undefined
    }

    /** The ConPTY the session actually runs on (`PtyStream.conpty`): xterm reflows only on the bundled one */
    setConpty (conpty: 'bundled'|'system'|undefined): void {
        this.conpty = conpty
        const windowsPty = this.windowsPty()
        // An unloaded tab's xterm is disposed; the next one is created with it
        if (windowsPty && this.unloaded?.phase !== 'unloaded') {
            this.xterm.options.windowsPty = windowsPty
        }
    }

    /** Creates `xterm` with its addons and handlers, at the start and when an unloaded tab loads again */
    private createTerminal (cols?: number, rows?: number): void {
        this.xterm = new Terminal(initialXtermOptions(cols, rows, this.windowsPty()))
        this.xtermCore = this.xterm['_core']

        installKeyboardHandling(this.xterm, this.xtermCore, {
            platform: () => this.hostApp.platform,
            hotkeys: this.hotkeysService,
            altArrowIsMeta: () => this.configService.store.terminal.altArrowIsMeta,
            isAlternateScreenActive: () => this.isAlternateScreenActive(),
            input: data => this.input.next(data),
        })

        this.xterm.onBinary(data => {
            this.input.next(binaryStringToBytes(data))
        })
        this.xterm.onData(data => {
            this.input.next(stringToBytes(data))
        })
        this.xterm.onResize(({ cols, rows }) => {
            this.savedStateCache = null
            this.resize.next({ rows, columns: cols })
        })
        this.xterm.onWriteParsed(() => {
            this.savedStateCache = null
        })
        this.xterm.onTitleChange(title => {
            if (!this.replaying) {
                this.title.next(title)
            }
        })
        this.xterm.onSelectionChange(() => this.clipboard.selectionChanged())
        this.xterm.onBell(() => {
            if (!this.replaying) {
                this.bell.next()
            }
        })

        this.addons.load(this.xterm, status => {
            this.programStatus.next(status)
            this.reUnload.programStatusChanged(status)
        })

        this.xtermCore._scrollToBottom = this.xtermCore.scrollToBottom.bind(this.xtermCore)
        this.xtermCore.scrollToBottom = () => null

        // NOTE: xterm.onScroll only fires for content-driven scroll (new lines),
        // NOT for user wheel/keyboard scroll (xterm.js #3864, #3201). During
        // fast output, viewportY transiently equals baseY during xterm's
        // internal processing, so onScroll would falsely re-pin. We do NOT
        // use onScroll for pin state. Re-pinning happens only via:
        //   - wheel/keyboard event listeners (below)
        //   - explicit scrollToBottom() calls


        this.xterm.buffer.onBufferChange(() => {
            const altBufferActive = this.xterm.buffer.active.type === 'alternate'
            this.alternateScreenActive.next(altBufferActive)
        })
    }

    /**
     * Fires with the new `xterm` when an unloaded tab loads again. Anything set up on the old
     * one (addons, options, event handlers) has to be set up on it again.
     */
    get xtermReplaced$ (): Observable<Terminal> { return this.xtermReplaced }

    private isAtBottom (): boolean {
        const buffer = this.xterm.buffer.active
        return buffer.viewportY >= buffer.baseY - 1
    }

    private updatePinnedState (): void {
        if (!this.isXtermLoaded()) {
            return
        }
        this.pinnedToBottom = this.isAtBottom()
    }

    async attach (host: HTMLElement, profile: BaseTerminalProfile): Promise<void> {
        if (this.disposed) {
            return
        }
        this.element = host

        this.xterm.open(host)
        this.opened = true

        this.relayoutWebFonts()

        // Work around font loading bugs
        await new Promise(resolve => setTimeout(resolve, this.hostApp.platform === Platform.Web ? 1000 : 0))
        if (!this.isAttachActive()) {
            return
        }

        // Just configure the colors to avoid a flash
        this.configureColors(profile.terminalColorScheme)

        if (this.enableWebGL) {
            this.attachWebGLAddon()
            this.platformService.displayMetricsChanged$.pipe(
                takeUntil(this.destroyed$),
            ).subscribe(() => {
                this.renderer.clearTextureAtlas()
            })
        }

        // Allow an animation frame
        await new Promise(r => setTimeout(r, 100))
        if (!this.isAttachActive()) {
            return
        }

        this.ready.next()
        this.ready.complete()
        this.attachReady = true

        this.addons.loadSearch(this.xterm)

        window.addEventListener('resize', this.resizeHandler)

        // The GPU context is often dropped while the app is in the background;
        // retry recovery once the window is focused again and WebGL is usable.
        fromEvent(window, 'focus').pipe(
            takeUntil(this.destroyed$),
        ).subscribe(() => this.recoverRenderer())

        this.resizeHandler()

        // Allow an animation frame
        await new Promise(r => setTimeout(r, 0))
        if (!this.isAttachActive()) {
            return
        }

        // User-initiated scroll detection: only wheel and keyboard events
        // should unpin. xterm.onScroll is content-driven only and must never
        // unpin (see constructor comment). Use capture phase — xterm.js
        // handles wheel/key events on its internal viewport element and may
        // stop propagation, so bubbling listeners on host would never fire.
        const wheelHandler = (event: WheelEvent) => {
            // Immediately unpin on scroll-up so that writes arriving before
            // the next animation frame don't yank the viewport back down.
            if (event.deltaY < 0) {
                this.pinnedToBottom = false
            }
            requestAnimationFrame(() => this.updatePinnedState())
        }


        this.hotkeysService.hotkey$
            .pipe(
                takeUntil(this.destroyed$),
                filter(hk => [
                    'scroll-up',
                    'scroll-down',
                    'scroll-page-up',
                    'scroll-page-down',
                    'scroll-to-top',
                    'scroll-to-bottom',
                ].includes(hk)),
            ).subscribe(hk => {
                if ([
                    'scroll-up',
                    'scroll-page-up',
                    'scroll-to-top',
                ].includes(hk)) {
                    this.pinnedToBottom = false
                }

                requestAnimationFrame(() => this.updatePinnedState())
            })

        this.hostEventHandlers = {
            wheel: wheelHandler,
            dragOver: event => this.dragOver.next(event as DragEvent),
            drop: event => this.drop.next(event as DragEvent),
            mousedown: event => this.mouseEvent.next(event as MouseEvent),
            mouseup: event => this.mouseEvent.next(event as MouseEvent),
            rightButtonCapture: event => {
                // Tabby handles right-click itself (menu/paste/copy), so don't let
                // xterm also report it to apps with mouse tracking enabled - some of
                // them paste on right-click, doubling the paste.
                // With right-click turned off, the click is the app's instead.
                const e = event as MouseEvent
                const rightClick = e.button === 2 || e.button === 0 && e.ctrlKey
                if (rightClick && this.isMouseTrackingActive() && this.configService.store.terminal.rightClick !== 'off') {
                    // "immediate" also skips our own bubble listener when the host itself is the target
                    event.stopImmediatePropagation()
                    this.mouseEvent.next(e)
                }
            },
            mousewheel: event => this.mouseEvent.next(event as MouseEvent),
            contextmenu: event => {
                event.preventDefault()
                event.stopPropagation()
            },
        }

        host.addEventListener('wheel', this.hostEventHandlers.wheel, { capture: true, passive: true })
        host.addEventListener('dragOver', this.hostEventHandlers.dragOver)
        host.addEventListener('drop', this.hostEventHandlers.drop)
        host.addEventListener('mousedown', this.hostEventHandlers.mousedown)
        host.addEventListener('mouseup', this.hostEventHandlers.mouseup)
        host.addEventListener('mousedown', this.hostEventHandlers.rightButtonCapture, true)
        host.addEventListener('mouseup', this.hostEventHandlers.rightButtonCapture, true)
        host.addEventListener('mousewheel', this.hostEventHandlers.mousewheel)
        host.addEventListener('contextmenu', this.hostEventHandlers.contextmenu)

        this.resizeObserver = new window['ResizeObserver'](() => this.resizeHandler())
        this.resizeObserver.observe(host)
    }

    detach (_host: HTMLElement): void {
        const host = this.element
        window.removeEventListener('resize', this.resizeHandler)
        if (this.resizeTimeout !== undefined) {
            clearTimeout(this.resizeTimeout)
            this.resizeTimeout = undefined
        }
        if (this.resizeAnimationFrame !== undefined) {
            cancelAnimationFrame(this.resizeAnimationFrame)
            this.resizeAnimationFrame = undefined
        }
        this.resizePending = false
        if (host && this.hostEventHandlers) {
            host.removeEventListener('wheel', this.hostEventHandlers.wheel, true)
            host.removeEventListener('dragOver', this.hostEventHandlers.dragOver)
            host.removeEventListener('drop', this.hostEventHandlers.drop)
            host.removeEventListener('mousedown', this.hostEventHandlers.mousedown)
            host.removeEventListener('mouseup', this.hostEventHandlers.mouseup)
            host.removeEventListener('mousedown', this.hostEventHandlers.rightButtonCapture, true)
            host.removeEventListener('mouseup', this.hostEventHandlers.rightButtonCapture, true)
            host.removeEventListener('mousewheel', this.hostEventHandlers.mousewheel)
            host.removeEventListener('contextmenu', this.hostEventHandlers.contextmenu)
            this.hostEventHandlers = undefined
        }
        this.resizeObserver?.disconnect()
        this.resizeObserver = undefined
        this.opened = false
        this.element = undefined
    }

    destroy (): void {
        if (this.disposed) {
            return
        }
        this.disposed = true
        this.reUnload.cancel()
        if (this.element) {
            this.detach(this.element)
        }
        super.destroy()
        this.xtermReplaced.complete()
        this.unloaded = undefined
        this.renderer.release()
        this.xterm.dispose()
    }

    getSelection (): string {
        return this.isXtermLoaded() ? this.xterm.getSelection() : ''
    }

    copySelection (): void {
        this.clipboard.copy()
    }

    selectAll (): void {
        if (this.isXtermLoaded()) {
            this.xterm.selectAll()
        }
    }

    clearSelection (): void {
        if (this.isXtermLoaded()) {
            this.xterm.clearSelection()
        }
    }

    focus (): void {
        if (this.unloaded && this.unloaded.phase !== 'draining') {
            this.unloaded.focus = true
            return
        }
        setTimeout(() => {
            // Don't steal focus from modal dialogs (e.g. the SSH password prompt)
            // or the tab's own overlay inputs - the deferred focus from a window
            // focus event would otherwise land right after the user clicks into one
            const active = document.activeElement
            const tabHost = this.element?.parentElement
            if (
                active instanceof HTMLElement
                && active !== this.xterm.textarea
                && active.matches('input, textarea, select')
                && ((tabHost?.contains(active) ?? false) || active.closest('.modal') !== null)
            ) {
                return
            }
            this.xterm.focus()
        })
    }

    async write (data: string): Promise<void> {
        if (this.unloaded) {
            this.queue(this.unloaded, data)
            return
        }
        const write = this.writeToXterm(data)
        this.writesInFlight.add(write)
        try {
            await write
        } finally {
            this.writesInFlight.delete(write)
        }
    }

    private async writeToXterm (data: string): Promise<void> {
        // Capture pinned state before the write — the async write yields
        // to the event loop, and RAF callbacks (e.g. from wheel events)
        // could change pinnedToBottom mid-write.
        const wasPinned = this.pinnedToBottom
        const savedViewportY = this.xterm.buffer.active.viewportY
        await this.flowControl.write(data)
        if (wasPinned) {
            this.xtermCore._scrollToBottom()
        } else {
            // Restore scroll position — xterm internally disturbs viewportY
            // during fast output, and the patched-out scrollToBottom no-op
            // prevents xterm from correcting it.
            const maxScroll = this.xterm.buffer.active.baseY
            const targetY = Math.min(savedViewportY, maxScroll)
            if (this.xterm.buffer.active.viewportY !== targetY) {
                this.xterm.scrollToLine(targetY)
            }
        }
    }

    clear (): void {
        this.savedStateCache = null
        if (this.unloaded) {
            this.queue(this.unloaded, xterm => xterm.clear())
            return
        }
        this.xterm.clear()
    }

    resetTerminalModes (): void {
        // Disable mouse tracking modes (normal, button-event, any-event)
        // and SGR extended mouse mode to prevent stale mouse tracking
        // from leaking escape sequences as text after session reconnection
        this.writeDirect('\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l')
        // Disable bracketed paste mode
        this.writeDirect('\x1b[?2004l')
        // Re-enable the cursor (DECTCEM). The old session may have died while an
        // application had hidden it with ?25l; the reused xterm keeps that state
        // and the new shell does not necessarily emit ?25h, leaving no cursor
        // after a reconnect (#11307).
        this.writeDirect('\x1b[?25h')
    }

    /** Writes past flow control and the scroll pinning */
    private writeDirect (data: string): void {
        if (this.unloaded) {
            this.queue(this.unloaded, data)
        } else {
            this.xterm.write(data)
        }
    }

    visualBell (): void {
        if (this.element) {
            this.element.style.animation = 'none'
            // Force a synchronous reflow so the browser registers the cleared
            // animation before it is reassigned. Without this, repeated bells
            // arriving while a shake is still playing coalesce into a single
            // frame and the animation fails to restart (#11303).
            void this.element.offsetWidth
            this.element.style.animation = 'terminalShakeFrames 0.3s ease'
        }
    }

    scrollToTop (): void {
        this.pinnedToBottom = false
        if (!this.isXtermLoaded()) {
            this.unloaded!.pinned = false
            this.unloaded!.viewportY = 0
            return
        }
        this.xterm.scrollToTop()
    }

    scrollPages (pages: number): void {
        if (this.isXtermLoaded()) {
            this.xterm.scrollPages(pages)
            this.updatePinnedState()
        }
    }

    scrollLines (amount: number): void {
        if (this.isXtermLoaded()) {
            this.xterm.scrollLines(amount)
            this.updatePinnedState()
        }
    }

    scrollToBottom (): void {
        this.pinnedToBottom = true
        if (!this.isXtermLoaded()) {
            this.unloaded!.pinned = true
            return
        }
        this.xtermCore._scrollToBottom()
    }

    private configureColors (scheme: TerminalColorScheme | null): void {
        const appColorScheme = this.themes._getActiveColorScheme()

        scheme = scheme ?? appColorScheme

        const theme = xtermTheme(scheme, getXtermBackgroundColor(this.configService, this.themes, scheme), this.configService.store.terminal)

        if (!deepEqual(this.configuredTheme, theme)) {
            this.xterm.options.theme = theme
            this.configuredTheme = theme
        }
    }

    configure (profile: BaseTerminalProfile): void {
        const config = this.configService.store
        this.profile = profile
        if (this.unloaded?.phase === 'unloaded') {
            // Applied when it loads
            return
        }
        // `scrollback` may shrink the buffer
        this.savedStateCache = null

        setTimeout(() => {
            if (this.disposed) {
                return
            }
            if (this.xterm.cols && this.xterm.rows && this.xtermCore.charMeasure) {
                if (this.xtermCore.charMeasure) {
                    this.xtermCore.charMeasure.measure(this.xtermCore.options)
                }
                if (this.xtermCore.renderer) {
                    this.xtermCore.renderer._updateDimensions()
                }
                this.resizeHandler()
            }
        })

        this.xtermCore.browser = {
            ...this.xtermCore.browser,
            isWindows: this.hostApp.platform === Platform.Windows,
            isLinux: this.hostApp.platform === Platform.Linux,
            isMac: this.hostApp.platform === Platform.macOS,
        }

        const fontFamily = getCSSFontFamily(config)
        this.fontFamily = fontFamily
        if (this.xterm.options.fontFamily !== fontFamily) {
            this.xterm.options.fontFamily = fontFamily
            if (this.opened) {
                this.relayoutWebFonts()
            }
        }
        this.addons.applyUnicodeWidth(this.xterm)
        for (const [key, value] of Object.entries(xtermConfigOptions(config.terminal, this.hostApp.platform))) {
            (this.xterm.options as Record<string, unknown>)[key] = value
        }
        this.configuredFontSize = config.terminal.fontSize
        this.configuredLinePadding = config.terminal.linePadding
        this.setFontSize()

        this.clipboard.copyOnSelect = config.terminal.copyOnSelect

        this.configureColors(profile.terminalColorScheme)

        if (this.opened && !this.unloaded && config.terminal.ligatures && this.hostApp.platform !== Platform.Web) {
            this.addons.loadLigatures(() => this.xterm, () => this.disposed)
        }
    }

    setZoom (zoom: number): void {
        this.zoom = zoom
        if (this.unloaded?.phase === 'unloaded') {
            this.unloaded.geometry = undefined
            return
        }
        this.setFontSize()
        this.resizeHandler()
    }

    findNext (term: string, searchOptions?: SearchOptions): SearchState {
        if (!this.isXtermLoaded()) {
            return { resultCount: 0 }
        }
        this.clipboard.searching()
        return this.addons.findNext(term, searchOptions)
    }

    findPrevious (term: string, searchOptions?: SearchOptions): SearchState {
        if (!this.isXtermLoaded()) {
            return { resultCount: 0 }
        }
        this.clipboard.searching()
        return this.addons.findPrevious(term, searchOptions)
    }

    cancelSearch (): void {
        if (this.isXtermLoaded()) {
            this.addons.search.clearDecorations()
        }
        this.focus()
    }

    /**
     * Tab recovery calls this for every terminal tab every 30 s (and after tab changes).
     * Serializing 1000 lines takes ~25 ms per tab, so the result is reused until the
     * terminal parses output, resizes, is cleared or reconfigured.
     */
    saveState (options?: SaveStateOptions): any {
        if (this.unloaded && this.unloaded.phase !== 'draining') {
            return this.unloaded.recoveryOutput()
        }
        if (options?.live) {
            // Another window carries on from this exact state: everything, as it is now
            return this.serializeAddon.serialize({ scrollback: this.xterm.options.scrollback })
        }
        this.savedStateCache ??= flattenString(this.serializeAddon.serialize({
            excludeAltBuffer: true,
            excludeModes: true,
            scrollback: 1000,
        }))
        return this.savedStateCache
    }

    async waitForWrites (): Promise<void> {
        // A live transfer serializes the real buffer, so an unloaded tab loads first
        await this.load()
        await this.flowControl.drain()
    }

    restoreState (state: string): void {
        this.writeDirect(state)
    }

    supportsBracketedPaste (): boolean {
        const scanned = this.scannedModes()
        return scanned ? scanned.bracketedPaste : this.xterm.modes.bracketedPasteMode
    }

    isMouseTrackingActive (): boolean {
        const scanned = this.scannedModes()
        return scanned ? scanned.mouseTracking : this.xterm.modes.mouseTrackingMode !== 'none'
    }

    isAlternateScreenActive (): boolean {
        const scanned = this.scannedModes()
        return scanned ? scanned.alternateScreen : this.xterm.buffer.active.type === 'alternate'
    }

    private scannedModes () {
        return this.unloaded?.scannedModes
    }

    /** Whether `xterm` is a live terminal with all output written to it so far */
    private isXtermLoaded (): boolean {
        return !this.unloaded || this.unloaded.phase === 'draining'
    }

    private setFontSize () {
        if (this.unloaded?.phase === 'unloaded') {
            return
        }
        const { fontSize, lineHeight } = xtermFontSizeOptions(this.configuredFontSize, this.configuredLinePadding, this.zoom)
        this.xterm.options.fontSize = fontSize
        this.xterm.options.lineHeight = lineHeight
        this.resizeHandler()
    }

    /**
     * Redraw the terminal and recover the renderer when its tab is shown again.
     * Reactivating clears stale renderer state left behind while the tab was
     * hidden, recreates a renderer released by deactivate(), and flushes any
     * GPU context recovery deferred until now.
     */
    reactivate (): void {
        this.reUnload.cancel()
        if (this.unloaded) {
            this.load().then(() => {
                if (!this.disposed && !this.unloaded) {
                    this.reactivate()
                }
            })
            return
        }
        this.renderer.show(this.isAttachActive())
    }

    /**
     * Frees the WebGL renderer of a tab that has stayed hidden; reactivate() recreates it.
     * Hidden tabs are parked off-screen, not display:none, so each would otherwise hold a GPU
     * context, and WebView2 and WebKit keep only about 16 live ones before evicting the oldest.
     */
    deactivate (): void {
        if (!this.isAttachActive() || !this.webGLAddon) {
            return
        }
        this.renderer.hide()
    }

    /**
     * Disposes the xterm of a hidden tab to free its buffer, keeping a snapshot of it; output that
     * arrives meanwhile is buffered and replayed by reactivate(). Refused in the alternate screen,
     * with inline images, and before the terminal is attached. Resolves whether it unloaded.
     */
    async unload (): Promise<boolean> {
        if (this.unloaded || !this.isAttachActive() || !this.attachReady || this.addons.image?.storageUsage || !canSnapshot(this.xterm)) {
            return false
        }
        // The records live in the addon, which goes with xterm: keep a shown status up to date
        if (this.programStatus.value) {
            this.reUnload.heldByStatus = true
            return false
        }
        const unloaded = new UnloadedTerminal(this.xterm.cols, this.xterm.rows, this.pinnedToBottom)
        this.unloaded = unloaded
        // Writes from now on are queued: let xterm parse the ones it already has
        await Promise.all(this.writesInFlight)
        await new Promise<void>(resolve => this.xterm.write('', resolve))
        if (this.unloaded !== unloaded) {
            // reactivate() or destroy() came first
            return false
        }
        if (this.disposed || !canSnapshot(this.xterm)) {
            this.cancelUnload(unloaded)
            return false
        }

        const started = performance.now()
        unloaded.recoveryState = this.saveState()
        unloaded.snapshot = captureSnapshot(this.xterm, this.serializeAddon)
        unloaded.pinned = this.pinnedToBottom
        unloaded.viewportY = this.xterm.buffer.active.viewportY
        unloaded.geometry = measureGeometry(this.xterm, this.xtermCore)
        unloaded.scanner = new OutputScanner({
            bracketedPaste: this.xterm.modes.bracketedPasteMode,
            alternateScreen: false,
            mouseTracking: this.xterm.modes.mouseTrackingMode !== 'none',
        })
        this.renderer.hide()
        this.savedStateCache = null
        this.xterm.dispose()
        // Drop every reference to the disposed xterm
        this.xterm = standInTerminal(unloaded.cols, unloaded.rows)
        this.xtermCore = this.xterm['_core']
        this.addons.reset()
        unloaded.phase = 'unloaded'
        for (const item of unloaded.pending) {
            if (typeof item === 'string') {
                this.scan(unloaded, item)
            }
        }
        this.unloadStats.unloads++
        this.unloadStats.lastUnloadMs = performance.now() - started
        this.unloadStats.snapshotSize = unloaded.snapshot.size
        return true
    }

    /** Whether the xterm is disposed (or being re-created) to save memory */
    get isUnloaded (): boolean {
        return !!this.unloaded && this.unloaded.phase !== 'draining'
    }

    /** Re-creates an unloaded terminal from its snapshot and the output since */
    private load (): Promise<void> {
        const unloaded = this.unloaded
        if (!unloaded) {
            return Promise.resolve()
        }
        if (unloaded.phase === 'draining') {
            this.cancelUnload(unloaded)
            return Promise.resolve()
        }
        unloaded.loading ??= this.recreate(unloaded)
        return unloaded.loading
    }

    private async recreate (unloaded: UnloadedTerminal): Promise<void> {
        const started = performance.now()
        const snapshot = unloaded.snapshot!
        unloaded.phase = 'loading'
        this.xterm.dispose()
        this.createTerminal(snapshot.cols, snapshot.rows)
        if (this.profile) {
            this.configure(this.profile)
        }
        const xterm = this.xterm
        this.replaying = true
        try {
            await unloaded.replay(xterm)
        } finally {
            this.replaying = false
        }
        if (this.unloaded !== unloaded || this.disposed) {
            return
        }
        // Writes go to xterm again once this is unset, so everything until then is synchronous
        unloaded.flush(xterm)
        this.unloaded = undefined
        if (this.element) {
            xterm.open(this.element)
            this.addons.loadSearch(this.xterm)
            if (this.profile) {
                this.configure(this.profile)
            }
        }
        this.pinnedToBottom = unloaded.pinned
        if (unloaded.pinned) {
            this.xtermCore._scrollToBottom()
        } else {
            xterm.scrollToLine(Math.min(unloaded.viewportY, xterm.buffer.active.baseY))
        }
        this.alternateScreenActive.next(this.isAlternateScreenActive())
        this.xtermReplaced.next(xterm)
        this.resizeHandler()
        if (unloaded.focus) {
            this.focus()
        }
        this.unloadStats.loads++
        this.unloadStats.lastLoadMs = performance.now() - started
    }

    /** unload() didn't get past draining: hand xterm what was queued */
    private cancelUnload (unloaded: UnloadedTerminal): void {
        this.unloaded = undefined
        for (const item of unloaded.pending) {
            if (typeof item === 'string') {
                this.write(item)
            } else if (typeof item === 'function') {
                item(this.xterm)
            }
        }
    }

    private queue (unloaded: UnloadedTerminal, item: PendingOutput): void {
        unloaded.push(item)
        if (typeof item !== 'string') {
            return
        }
        if (unloaded.phase === 'draining') {
            // Scanned once the snapshot is taken
            return
        }
        this.scan(unloaded, item)
        if (unloaded.phase === 'unloaded' && unloaded.overflowing) {
            // Parse it rather than hold on to more; unload again if the tab stays hidden
            this.loadAndReUnload()
        }
    }

    /** Loads a hidden terminal to parse its output, and unloads it again if the tab stays hidden */
    private loadAndReUnload (): void {
        this.load().then(() => {
            if (!this.disposed && !this.unloaded) {
                this.reUnload.schedule()
            }
        })
    }

    /** Reports the bells and titles in output that isn't parsed yet */
    private scan (unloaded: UnloadedTerminal, data: string): void {
        const scanner = unloaded.scanner
        if (!scanner) {
            return
        }
        const wasAlternate = scanner.modes.alternateScreen
        const { bells, title, programStatus } = scanner.feed(data)
        if (bells) {
            this.bell.next()
        }
        if (title !== undefined) {
            this.title.next(title)
        }
        if (scanner.modes.alternateScreen !== wasAlternate) {
            this.alternateScreenActive.next(scanner.modes.alternateScreen)
        }
        if (programStatus && this.configService.store.terminal.programStatus !== false && unloaded.phase === 'unloaded') {
            // Only the addon parses reports and answers the query: let it, while the tab is hidden
            this.loadAndReUnload()
        }
    }

    /** FitAddon.proposeDimensions() for an unloaded terminal: the program sees resizes as before */
    private resizeUnloaded (): void {
        const unloaded = this.unloaded
        const size = this.element ? unloaded?.proposeSize(this.element) : undefined
        if (!unloaded || !size) {
            return
        }
        const { cols, rows } = size
        if (cols !== unloaded.cols || rows !== unloaded.rows) {
            unloaded.cols = cols
            unloaded.rows = rows
            this.queue(unloaded, { cols, rows })
            this.resize.next({ columns: cols, rows })
        }
    }

    private attachWebGLAddon (): void {
        this.renderer.attach()
    }

    private recoverRenderer (): void {
        if (this.pendingRendererRecovery) {
            this.renderer.recover()
        }
    }

    private redraw (): void {
        const renderService = this.xtermCore._renderService
        renderService?.clear()
        // handleResize() alone is a no-op when cols/rows are unchanged
        // resizeHandler() runs a real fitAddon.fit() and an
        // explicit _renderRows(), forcing a full repaint
        this.resizeHandler()
        renderService?.handleResize(this.xterm.cols, this.xterm.rows)
    }

    private getSelectionAsHTML (): string {
        return this.serializeAddon.serializeAsHTML({ includeGlobalBackground: true, onlySelection: true  })
    }

    override programExited (): void {
        if (this.disposed) {
            return
        }
        // After the last output is parsed, so its final report still counts
        if (this.unloaded && this.unloaded.phase !== 'draining') {
            this.queue(this.unloaded, () => this.addons.programStatus?.processExited())
            return
        }
        this.xterm.write('', () => this.addons.programStatus?.processExited())
    }

    override programStatusSeen (): void {
        if (!this.isXtermLoaded()) {
            // Never unloaded with a status shown; a reload reports its records afresh
            return
        }
        const addon = this.addons.programStatus
        for (const record of addon?.records ?? []) {
            if (record.state === 'done') {
                addon!.clear(record.id)
            }
        }
    }

    private relayoutWebFonts (): void {
        this.addons.relayoutWebFonts(() => this.xterm, () => this.fontFamily, () => this.disposed, () => {
            this.renderer.clearTextureAtlas()
            this.xterm.refresh(0, this.xterm.rows - 1)
        })
    }

}

/** @hidden */
export class XTermWebGLFrontend extends XTermFrontend {
    protected enableWebGL = true
}
