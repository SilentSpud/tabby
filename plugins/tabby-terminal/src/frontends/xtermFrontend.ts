import { BehaviorSubject, Observable, Subject, filter, firstValueFrom, fromEvent, takeUntil } from 'rxjs'
import {
    ConfigService, Injector, deepEqual, getCSSFontFamily, getWindows10Build, HostAppService, HotkeysService, isWindowsBuild,
    Platform, PlatformService, TerminalColorScheme, ThemesService,
    WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_REFLOW_SUPPORTED,
    binaryStringToBytes, stringToBytes, hostInfo, TranslateService,
} from 'tabby-core'
import { Frontend, SaveStateOptions, SearchOptions, SearchState } from './frontend'
import { Terminal, ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { LigaturesAddon } from '@xterm/addon-ligatures'
import { ISearchOptions, SearchAddon } from '@xterm/addon-search'
import { WebglAddon } from '@xterm/addon-webgl'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SerializeAddon } from '@xterm/addon-serialize'
import { ImageAddon, type IImageAddonOptions } from '@xterm/addon-image'
import { WebFontsAddon } from '@xterm/addon-web-fonts'
import { ProgramStatusAddon } from '@xterm/addon-program-status'
import { UnicodeGraphemesAddon } from '../vendor/unicode-graphemes/UnicodeGraphemesAddon'
import { summarizeProgramStatus } from './programStatus'
import { BaseTerminalProfile } from '../api/interfaces'
import { getXtermBackgroundColor } from '../helpers'
import { generatePalette } from '../generatePalette'
import { disposeWebglAddon } from './webglAddon'
import { isWindowsIMESyntheticKeyDown } from './windowsIme'
import { WebglRecoveryBudget } from './webglRecoveryBudget'
import { XtermSnapshot, canSnapshot, captureSnapshot, flattenString, restoreSnapshot } from './xtermSnapshot'
import { OutputScanner } from './outputScanner'
import './xterm.css'

const COLOR_NAMES = [
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
]

// Fcitx5 applies Chinese punctuation during the browser's default text-input
// processing. If xterm handles these keys on keydown, it calls preventDefault()
// before Fcitx5 can emit the converted keypress/input event.
const LINUX_IME_TEXT_KEY_CODES = new Set([
    'Backquote',
    'Backslash',
    'BracketLeft',
    'BracketRight',
    'Comma',
    'Period',
    'Quote',
    'Semicolon',
    'Slash',
])

function isIMETextKey (event: KeyboardEvent): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey) {
        return false
    }
    return LINUX_IME_TEXT_KEY_CODES.has(event.code) || event.code === 'Space' && event.shiftKey
}

/**
 * Limits for SIXEL and iTerm2 inline images, which come from untrusted program output.
 * Each terminal keeps its own image storage, so it is kept well below the addon's 128 MB default.
 */
const IMAGE_ADDON_OPTIONS: IImageAddonOptions = {
    pixelLimit: 4096 * 4096,
    storageLimit: 32,
    sixelSizeLimit: 8 * 1024 * 1024,
    iipSizeLimit: 8 * 1024 * 1024,
}

/** Output an unloaded terminal buffers before it loads again to parse it (UTF-16 code units) */
const MAX_PENDING_OUTPUT = 2 * 1024 * 1024
/** The most of that output a recovery token keeps */
const MAX_RECOVERED_PENDING_OUTPUT = 64 * 1024
/** How soon a terminal that loaded to take in more output than that is unloaded again */
const RE_UNLOAD_DELAY = 30 * 1000

type PendingOutput = string | { cols: number, rows: number } | ((xterm: Terminal) => void)

/** A terminal whose xterm is disposed while its tab is hidden: see XTermFrontend.unload() */
interface Unloaded {
    /** draining: waiting for xterm to parse what it has; unloaded: xterm disposed; loading: being re-created */
    phase: 'draining'|'unloaded'|'loading'
    /** Output, resizes and calls since unload() began, in order */
    pending: PendingOutput[]
    pendingSize: number
    snapshot?: XtermSnapshot
    scanner?: OutputScanner
    cols: number
    rows: number
    geometry?: { cellWidth: number, cellHeight: number, paddingH: number, paddingV: number, scrollbar: number }
    pinned: boolean
    viewportY: number
    /** saveState()'s result at unload */
    recoveryState: string
    focus: boolean
    loading?: Promise<void>
}

/** @hidden */
export interface UnloadStats {
    unloads: number
    loads: number
    lastUnloadMs: number
    lastLoadMs: number
    snapshotSize: number
}

class FlowControl {
    private blocked = false
    private blocked$ = new BehaviorSubject<boolean>(false)
    private pendingCallbacks = 0
    private lowWatermark = 5
    private highWatermark = 10
    private bytesWritten = 0
    private bytesThreshold = 1024 * 128
    /** Writes waiting for the parser to catch up */
    private waiting = 0

    constructor (private xterm: () => Terminal) { }

    async write (data: string) {
        if (this.blocked) {
            this.waiting++
            await firstValueFrom(this.blocked$.pipe(filter(x => !x)))
            this.waiting--
        }
        this.bytesWritten += data.length
        if (this.bytesWritten > this.bytesThreshold) {
            this.pendingCallbacks++
            this.bytesWritten = 0
            if (!this.blocked && this.pendingCallbacks > this.highWatermark) {
                this.blocked = true
                this.blocked$.next(true)
            }
            this.xterm().write(data, () => {
                this.pendingCallbacks--
                if (this.blocked && this.pendingCallbacks < this.lowWatermark) {
                    this.blocked = false
                    this.blocked$.next(false)
                }
            })
        } else {
            this.xterm().write(data)
        }
    }

    /** Resolves once everything written so far has been parsed */
    async drain (): Promise<void> {
        while (this.blocked || this.waiting) {
            await (this.blocked ? firstValueFrom(this.blocked$.pipe(filter(x => !x))) : Promise.resolve())
        }
        await new Promise<void>(resolve => this.xterm().write('', resolve))
    }
}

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
    private copyOnSelect = false
    private preventNextOnSelectionChangeEvent = false
    private search!: SearchAddon
    private searchState: SearchState = { resultCount: 0 }
    private fitAddon!: FitAddon
    private serializeAddon!: SerializeAddon
    private imageAddon?: ImageAddon
    private webFonts: WebFontsAddon
    private programStatusAddon?: ProgramStatusAddon
    private translate: TranslateService
    private ligaturesAddon?: LigaturesAddon
    private ligaturesLoading = false
    private webGLAddon?: WebglAddon
    private webGLCanvas?: HTMLCanvasElement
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
    private unloaded?: Unloaded
    private reUnloadTimeout?: ReturnType<typeof setTimeout>
    /** The family configure() last set, and a count of relayouts so only the latest redraws */
    private fontFamily?: string
    private webFontsGeneration = 0
    /** unload() was refused for a live program status: retried once the status clears */
    private unloadHeldByStatus = false
    /** Pending output is being replayed: its bells and titles were reported when it arrived */
    private replaying = false
    private profile?: BaseTerminalProfile
    private xtermReplaced = new Subject<Terminal>()
    /** @hidden */
    unloadStats: UnloadStats = { unloads: 0, loads: 0, lastUnloadMs: 0, lastLoadMs: 0, snapshotSize: 0 }
    private pinnedToBottom = true
    private pendingRendererRecovery = false
    private rendererRecoveryBudget = new WebglRecoveryBudget()
    private rendererReleasedWhileHidden = false

    private configService: ConfigService
    private hotkeysService: HotkeysService
    private platformService: PlatformService
    private hostApp: HostAppService
    private themes: ThemesService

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
        this.translate = injector.get(TranslateService)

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

                    this.fitAddon.fit()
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

    /** Creates `xterm` with its addons and handlers, at the start and when an unloaded tab loads again */
    private createTerminal (cols?: number, rows?: number): void {
        this.xterm = new Terminal({
            // xterm rejects an undefined size (logging an error) rather than using its default
            ...cols && rows ? { cols, rows } : {},
            allowTransparency: true,
            allowProposedApi: true,
            overviewRuler: { width: 8 },
            windowsPty: hostInfo.platform === 'win32' ? {
                backend: this.configService.store.terminal.useConPTY ? 'conpty' : 'winpty',
                buildNumber: this.configService.store.terminal.useConPTY && isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED)
                    ? WIN_BUILD_CONPTY_REFLOW_SUPPORTED
                    : getWindows10Build(),
            } : undefined,
        })
        this.xtermCore = this.xterm['_core']

        // xterm.js#6054 does this in _keyDown itself. Keep the workaround at
        // that boundary so Shift cannot overwrite a previous keydown's state.
        const oldKeyDown = this.xtermCore._keyDown.bind(this.xtermCore)
        this.xtermCore._keyDown = (event: KeyboardEvent) => {
            if (this.hostApp.platform !== Platform.Windows || event.key !== 'Shift' && event.keyCode !== 16) {
                return oldKeyDown(event)
            }

            // Sogou can commit preedit text when Shift switches to English.
            // Preserve the existing value so Shift itself does not arm
            // xterm's input fallback guard.
            const keyDownSeen = this.xtermCore._keyDownSeen
            const result = oldKeyDown(event)
            this.xtermCore._keyDownSeen = keyDownSeen
            return result
        }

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
        this.xterm.onSelectionChange(() => {
            if (this.getSelection()) {
                if (this.copyOnSelect && !this.preventNextOnSelectionChangeEvent) {
                    this.copySelection()
                }
                this.preventNextOnSelectionChangeEvent = false
            }
        })
        this.xterm.onBell(() => {
            if (!this.replaying) {
                this.bell.next()
            }
        })

        this.fitAddon = new FitAddon()
        this.serializeAddon = new SerializeAddon()
        this.search = new SearchAddon()
        this.xterm.loadAddon(this.fitAddon)
        this.xterm.loadAddon(this.serializeAddon)
        this.xterm.loadAddon(new Unicode11Addon())
        this.xterm.loadAddon(new UnicodeGraphemesAddon())
        this.applyUnicodeWidth()
        // Relayout by hand once the font family is set, see attach()
        this.webFonts = new WebFontsAddon(false)
        this.xterm.loadAddon(this.webFonts)

        // Loaded only where it is shown: the addon tells programs that ask that their status is visible
        if (this.configService.store.terminal.programStatus !== false) {
            this.programStatusAddon = new ProgramStatusAddon()
            this.xterm.loadAddon(this.programStatusAddon)
            const describe = (state: string) => ({
                working: this.translate.instant('Working'),
                blocked: this.translate.instant('Waiting for you'),
                error: this.translate.instant('Failed'),
                done: this.translate.instant('Done'),
            })[state] ?? state
            this.programStatusAddon.onChange(records => {
                const status = summarizeProgramStatus(records, describe)
                this.programStatus.next(status)
                if (!status && this.unloadHeldByStatus) {
                    this.scheduleReUnload()
                }
            })
        }

        this.imageAddon = undefined
        if (this.configService.store.terminal.sixel) {
            this.imageAddon = new ImageAddon(IMAGE_ADDON_OPTIONS)
            this.xterm.loadAddon(this.imageAddon)
        }

        const keyboardEventHandler = (name: string, event: KeyboardEvent) => {
            if (this.isAlternateScreenActive()) {
                let modifiers = 0
                modifiers += event.ctrlKey ? 1 : 0
                modifiers += event.altKey ? 1 : 0
                modifiers += event.shiftKey ? 1 : 0
                modifiers += event.metaKey ? 1 : 0
                if (event.key.startsWith('Arrow') && modifiers === 1) {
                    return true
                }
            }

            // Ctrl-/
            if (event.type === 'keydown' && event.key === '/' && event.ctrlKey) {
                this.input.next(binaryStringToBytes('\u001f'))
                return false
            }

            // Ctrl-@
            if (event.type === 'keydown' && event.key === '@' && event.ctrlKey) {
                this.input.next(binaryStringToBytes('\u0000'))
                return false
            }

            this.hotkeysService.pushKeyEvent(name, event)

            let ret = true
            if (this.hotkeysService.matchActiveHotkey(true) !== null) {
                event.stopPropagation()
                event.preventDefault()
                ret = false
            }
            return ret
        }

        this.xterm.attachCustomKeyEventHandler((event: KeyboardEvent) => {
            if (isWindowsIMESyntheticKeyDown(this.hostApp.platform === Platform.Windows, event)) {
                // Not a real keystroke: keep it away from the hotkeys and from xterm's
                // CompositionHelper, which would flush the preedit (Eugeny/tabby#11916)
                return false
            }
            if (this.hostApp.platform !== Platform.Web) {
                if (
                    event.getModifierState('Meta') && event.key.toLowerCase() === 'v' ||
                    event.key === 'Insert' && event.shiftKey
                ) {
                    event.preventDefault()
                    return false
                }
            }
            if (event.getModifierState('Meta') && event.key.startsWith('Arrow')) {
                return false
            }

            // xterm calls this handler for keypress and keyup too, so pass the real
            // event type - labelling them all as keydown makes the hotkey service
            // match the same keystroke several times.
            const handled = keyboardEventHandler(event.type, event)
            if (!handled) {
                // a hotkey claimed the event and already cancelled it
                return false
            }

            // xterm 6 sends Alt+Left/Right as ESC[1;3D/C, which shells don't bind by default.
            // Keep xterm 5's word-jump sequences unless the user wants the Meta-modified arrows.
            if (
                !this.configService.store.terminal.altArrowIsMeta &&
                event.type === 'keydown' && event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey &&
                (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            ) {
                const left = event.key === 'ArrowLeft'
                const seq = this.hostApp.platform === Platform.macOS ? left ? '\x1bb' : '\x1bf' : left ? '\x1b[1;5D' : '\x1b[1;5C'
                this.input.next(binaryStringToBytes(seq))
                return false
            }

            if (event.type === 'keydown' && this.hostApp.platform === Platform.Linux && isIMETextKey(event)) {
                // Returning false keeps xterm from sending/cancelling keydown.
                // The resulting keypress/input event contains either the IME
                // commit string or the original character when IME is inactive.
                return false
            }

            return handled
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

        const oldKeyUp = this.xtermCore._keyUp.bind(this.xtermCore)
        this.xtermCore._keyUp = (e: KeyboardEvent) => {
            this.xtermCore.updateCursorStyle(e)
            if (keyboardEventHandler('keyup', e)) {
                oldKeyUp(e)
            }
        }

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

    private loadSearchAddon (): void {
        this.xterm.loadAddon(this.search)
        this.search.onDidChangeResults(state => {
            this.searchState = state
        })
    }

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

        // Web fonts (the bundled Nerd Font fallback among them) only download once something asks for
        // them; xterm measured and drew with a stand-in until then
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
                this.webGLAddon?.clearTextureAtlas()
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

        this.loadSearchAddon()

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
        this.cancelReUnload()
        if (this.element) {
            this.detach(this.element)
        }
        super.destroy()
        this.xtermReplaced.complete()
        this.unloaded = undefined
        this.releaseWebGLAddon()
        this.xterm.dispose()
    }

    getSelection (): string {
        return this.isXtermLoaded() ? this.xterm.getSelection() : ''
    }

    copySelection (): void {
        const text = this.getSelection()
        if (!text.trim().length) {
            return
        }
        if (text.length < 1024 * 32 && this.configService.store.terminal.copyAsHTML) {
            this.platformService.setClipboard({
                text: this.getSelection(),
                html: this.getSelectionAsHTML(),
            })
        } else {
            this.platformService.setClipboard({
                text: this.getSelection(),
            })
        }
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

        const theme: ITheme = {
            foreground: scheme.foreground,
            selectionBackground: scheme.selection ?? '#88888888',
            selectionForeground: scheme.selectionForeground ?? undefined,
            background: getXtermBackgroundColor(this.configService, this.themes, scheme),
            cursor: scheme.cursor,
            cursorAccent: scheme.cursorAccent,
            overviewRulerBorder: '#00000000',
        }

        for (let i = 0; i < COLOR_NAMES.length; i++) {
            theme[COLOR_NAMES[i]] = scheme.colors[i]
        }

        if (this.configService.store.terminal.paletteGenerate) {
            theme.extendedAnsi = generatePalette(
                scheme.colors,
                scheme.background,
                scheme.foreground,
                this.configService.store.terminal.paletteHarmonious,
            )
        }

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
        this.applyUnicodeWidth()
        this.xterm.options.cursorStyle = {
            beam: 'bar',
        }[config.terminal.cursor] || config.terminal.cursor
        this.xterm.options.cursorBlink = config.terminal.cursorBlink
        this.xterm.options.macOptionIsMeta = config.terminal.altIsMeta
        if (this.hostApp.platform === Platform.macOS) {
            this.xterm.options.rightClickSelectsWord = config.terminal.rightClickSelectsWord
        }
        this.xterm.options.scrollback = config.terminal.scrollbackLines
        this.xterm.options.wordSeparator = config.terminal.wordSeparator
        this.xterm.options.drawBoldTextInBrightColors = config.terminal.drawBoldTextInBrightColors
        this.xterm.options.fontWeight = config.terminal.fontWeight
        this.xterm.options.fontWeightBold = config.terminal.fontWeightBold
        this.xterm.options.minimumContrastRatio = config.terminal.minimumContrastRatio
        this.configuredFontSize = config.terminal.fontSize
        this.configuredLinePadding = config.terminal.linePadding
        this.setFontSize()

        this.copyOnSelect = config.terminal.copyOnSelect

        this.configureColors(profile.terminalColorScheme)

        if (this.opened && !this.unloaded && config.terminal.ligatures && !this.ligaturesAddon && !this.ligaturesLoading && this.hostApp.platform !== Platform.Web) {
            // Off by default and ~180 KB (a font parser): loaded only when enabled
            this.ligaturesLoading = true
            import('@xterm/addon-ligatures').then(({ LigaturesAddon }) => {
                if (this.disposed) {
                    return
                }
                this.ligaturesAddon = new LigaturesAddon()
                this.xterm.loadAddon(this.ligaturesAddon)
            }).catch(error => {
                console.error('Could not load the ligatures addon:', error)
            }).finally(() => {
                this.ligaturesLoading = false
            })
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

    private getSearchOptions (searchOptions?: SearchOptions): ISearchOptions {
        return {
            ...searchOptions,
            decorations: {
                matchOverviewRuler: '#888888',
                activeMatchColorOverviewRuler: '#ffff00',
                matchBackground: '#888888',
                activeMatchBackground: '#ffff00',
            },
        }
    }

    private wrapSearchResult (result: boolean): SearchState {
        if (!result) {
            return { resultCount: 0 }
        }
        return this.searchState
    }

    findNext (term: string, searchOptions?: SearchOptions): SearchState {
        if (!this.isXtermLoaded()) {
            return { resultCount: 0 }
        }
        if (this.copyOnSelect) {
            this.preventNextOnSelectionChangeEvent = true
        }
        return this.wrapSearchResult(
            this.search.findNext(term, this.getSearchOptions(searchOptions)),
        )
    }

    findPrevious (term: string, searchOptions?: SearchOptions): SearchState {
        if (!this.isXtermLoaded()) {
            return { resultCount: 0 }
        }
        if (this.copyOnSelect) {
            this.preventNextOnSelectionChangeEvent = true
        }
        return this.wrapSearchResult(
            this.search.findPrevious(term, this.getSearchOptions(searchOptions)),
        )
    }

    cancelSearch (): void {
        if (this.isXtermLoaded()) {
            this.search.clearDecorations()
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
            // Only history: resizes are left out, and so is the start of a lot of output
            const output = this.unloaded.pending.filter(x => typeof x === 'string').join('')
            return this.unloaded.recoveryState + output.slice(-MAX_RECOVERED_PENDING_OUTPUT)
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

    /** Modes from the output scanner while the live xterm doesn't have all output yet */
    private scannedModes () {
        return this.unloaded?.phase === 'unloaded' || this.unloaded?.phase === 'loading' ? this.unloaded.scanner?.modes : undefined
    }

    /** Whether `xterm` is a live terminal with all output written to it so far */
    private isXtermLoaded (): boolean {
        return !this.unloaded || this.unloaded.phase === 'draining'
    }

    private setFontSize () {
        if (this.unloaded?.phase === 'unloaded') {
            return
        }
        const scale = Math.pow(1.1, this.zoom)
        this.xterm.options.fontSize = this.configuredFontSize * scale
        this.xterm.options.lineHeight = Math.max(1, (this.configuredFontSize + this.configuredLinePadding * 2) / this.configuredFontSize)
        this.resizeHandler()
    }

    /**
     * Redraw the terminal and recover the renderer when its tab is shown again.
     * Reactivating clears stale renderer state left behind while the tab was
     * hidden, recreates a renderer released by deactivate(), and flushes any
     * GPU context recovery deferred until now.
     */
    reactivate (): void {
        this.cancelReUnload()
        if (this.unloaded) {
            this.load().then(() => {
                if (!this.disposed && !this.unloaded) {
                    this.reactivate()
                }
            })
            return
        }
        if (this.rendererReleasedWhileHidden) {
            // Released on purpose, not lost: this spends no recovery budget
            this.rendererReleasedWhileHidden = false
            if (this.isAttachActive() && !this.webGLAddon) {
                this.attachWebGLAddon()
            }
            this.redraw()
        } else if (this.pendingRendererRecovery || this.enableWebGL && !this.webGLAddon) {
            // An app- or window-level GPU reset can blank the canvas without firing
            // xterm's per-canvas contextlost event, so pendingRendererRecovery stays
            // unset. Treat a WebGL frontend that has lost its addon as needing
            // recovery too, so a shown-but-blank pane always gets its context back
            // instead of relying on a manual window resize.
            this.pendingRendererRecovery = true
            this.recoverRenderer()
        } else {
            this.redraw()
        }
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
        this.releaseWebGLAddon()
        this.rendererReleasedWhileHidden = true
    }

    /**
     * Disposes the xterm of a hidden tab to free its buffer, keeping a snapshot of it; output that
     * arrives meanwhile is buffered and replayed by reactivate(). Refused in the alternate screen,
     * with inline images, and before the terminal is attached. Resolves whether it unloaded.
     */
    async unload (): Promise<boolean> {
        if (this.unloaded || !this.isAttachActive() || !this.attachReady || this.imageAddon?.storageUsage || !canSnapshot(this.xterm)) {
            return false
        }
        // The records live in the addon, which goes with xterm: keep a shown status up to date
        if (this.programStatus.value) {
            this.unloadHeldByStatus = true
            return false
        }
        const unloaded: Unloaded = {
            phase: 'draining',
            pending: [],
            pendingSize: 0,
            cols: this.xterm.cols,
            rows: this.xterm.rows,
            pinned: this.pinnedToBottom,
            viewportY: 0,
            recoveryState: '',
            focus: false,
        }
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
        unloaded.geometry = this.measureGeometry()
        unloaded.scanner = new OutputScanner({
            bracketedPaste: this.xterm.modes.bracketedPasteMode,
            alternateScreen: false,
            mouseTracking: this.xterm.modes.mouseTrackingMode !== 'none',
        })
        if (this.webGLAddon) {
            this.releaseWebGLAddon()
            this.rendererReleasedWhileHidden = true
        }
        this.ligaturesAddon = undefined
        this.searchState = { resultCount: 0 }
        this.savedStateCache = null
        this.xterm.dispose()
        // A disposed xterm keeps its buffer: drop every reference to it, leaving a tiny stand-in
        this.xterm = new Terminal({ cols: unloaded.cols, rows: unloaded.rows, scrollback: 0, allowProposedApi: true })
        this.xtermCore = this.xterm['_core']
        this.fitAddon = new FitAddon()
        this.serializeAddon = new SerializeAddon()
        this.search = new SearchAddon()
        this.imageAddon = undefined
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

    private async recreate (unloaded: Unloaded): Promise<void> {
        const started = performance.now()
        const snapshot = unloaded.snapshot!
        unloaded.phase = 'loading'
        this.xterm.dispose()
        this.createTerminal(snapshot.cols, snapshot.rows)
        if (this.profile) {
            this.configure(this.profile)
        }
        const xterm = this.xterm
        const written = () => new Promise<void>(resolve => xterm.write('', resolve))
        this.replaying = true
        try {
            await restoreSnapshot(xterm, snapshot)
            while (unloaded.pending.length) {
                const item = unloaded.pending.shift()!
                if (typeof item === 'string') {
                    xterm.write(item)
                    continue
                }
                await written()
                if (typeof item === 'function') {
                    item(xterm)
                } else {
                    xterm.resize(item.cols, item.rows)
                }
            }
            await written()
        } finally {
            this.replaying = false
        }
        if (this.unloaded !== unloaded || this.disposed) {
            return
        }
        // Writes go to xterm again once this is unset, so everything until then is synchronous
        while (unloaded.pending.length) {
            const item = unloaded.pending.shift()!
            if (typeof item === 'string') {
                xterm.write(item)
            } else if (typeof item === 'function') {
                item(xterm)
            } else {
                xterm.resize(item.cols, item.rows)
            }
        }
        this.unloaded = undefined
        if (this.element) {
            xterm.open(this.element)
            this.loadSearchAddon()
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
    private cancelUnload (unloaded: Unloaded): void {
        this.unloaded = undefined
        for (const item of unloaded.pending) {
            if (typeof item === 'string') {
                this.write(item)
            } else if (typeof item === 'function') {
                item(this.xterm)
            }
        }
    }

    private queue (unloaded: Unloaded, item: PendingOutput): void {
        unloaded.pending.push(item)
        if (typeof item !== 'string') {
            return
        }
        unloaded.pendingSize += item.length
        if (unloaded.phase === 'draining') {
            // Scanned once the snapshot is taken
            return
        }
        this.scan(unloaded, item)
        if (unloaded.phase === 'unloaded' && unloaded.pendingSize > MAX_PENDING_OUTPUT) {
            // Parse it rather than hold on to more; unload again if the tab stays hidden
            this.loadAndReUnload()
        }
    }

    /** Loads a hidden terminal to parse its output, and unloads it again if the tab stays hidden */
    private loadAndReUnload (): void {
        this.load().then(() => {
            if (!this.disposed && !this.unloaded) {
                this.scheduleReUnload()
            }
        })
    }

    private scheduleReUnload (): void {
        this.cancelReUnload()
        this.reUnloadTimeout = setTimeout(() => this.unload(), RE_UNLOAD_DELAY)
    }

    private cancelReUnload (): void {
        this.unloadHeldByStatus = false
        if (this.reUnloadTimeout !== undefined) {
            clearTimeout(this.reUnloadTimeout)
            this.reUnloadTimeout = undefined
        }
    }

    /** Reports the bells and titles in output that isn't parsed yet */
    private scan (unloaded: Unloaded, data: string): void {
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

    /** What FitAddon needs to size the terminal, kept so an unloaded one can follow its pane */
    private measureGeometry (): Unloaded['geometry'] {
        const cell = this.xtermCore._renderService?.dimensions?.css?.cell
        const element = this.xterm.element
        if (!cell?.width || !cell.height || !element) {
            return undefined
        }
        const style = getComputedStyle(element)
        const px = (name: string) => parseInt(style.getPropertyValue(name)) || 0
        return {
            cellWidth: cell.width,
            cellHeight: cell.height,
            paddingH: px('padding-left') + px('padding-right'),
            paddingV: px('padding-top') + px('padding-bottom'),
            scrollbar: this.xterm.options.scrollback === 0 ? 0 : this.xterm.options.overviewRuler?.width || 14,
        }
    }

    /** FitAddon.proposeDimensions() for an unloaded terminal: the program sees resizes as before */
    private resizeUnloaded (): void {
        const unloaded = this.unloaded
        const geometry = unloaded?.geometry
        if (!unloaded || !geometry || !this.element) {
            return
        }
        const style = getComputedStyle(this.element)
        const height = parseInt(style.getPropertyValue('height'))
        const width = Math.max(0, parseInt(style.getPropertyValue('width')))
        if (!height || !width) {
            return
        }
        const cols = Math.max(2, Math.floor((width - geometry.paddingH - geometry.scrollbar) / geometry.cellWidth))
        const rows = Math.max(1, Math.floor((height - geometry.paddingV) / geometry.cellHeight))
        if (cols !== unloaded.cols || rows !== unloaded.rows) {
            unloaded.cols = cols
            unloaded.rows = rows
            this.queue(unloaded, { cols, rows })
            this.resize.next({ columns: cols, rows })
        }
    }

    private attachWebGLAddon (): void {
        const addon = new WebglAddon()
        // xterm fires this when the GPU drops the canvas context (driver reset,
        // backgrounded app, too many live contexts). A released addon's loss is ours.
        addon.onContextLoss(() => {
            if (addon === this.webGLAddon) {
                this.onWebGLContextLoss()
            }
        })
        const before = new Set(this.canvases())
        this.xterm.loadAddon(addon)
        this.webGLAddon = addon
        // A tab shown before it was attached asked for recovery; this renderer answers it
        this.pendingRendererRecovery = false
        // The renderer's canvas is the new one without an xterm-*-layer class. Holding it lets
        // release lose its context without getContext() on canvases, which would create one
        this.webGLCanvas = this.canvases().find(canvas => !before.has(canvas) && !canvas.classList.length)
    }

    private canvases (): HTMLCanvasElement[] {
        return Array.from(this.xterm.element?.querySelectorAll('canvas') ?? [])
    }

    /**
     * Disposes the WebGL addon and frees its GPU context now: dispose() only detaches the
     * canvas, and its context stays allocated (and counted against the cap) until GC.
     */
    private releaseWebGLAddon (): void {
        const canvas = this.webGLCanvas
        disposeWebglAddon(this.webGLAddon)
        this.webGLAddon = undefined
        this.webGLCanvas = undefined
        if (!canvas) {
            return
        }
        try {
            // The canvas's existing context: it was created as webgl2
            const gl = canvas.getContext('webgl2')
            if (gl && !gl.isContextLost()) {
                gl.getExtension('WEBGL_lose_context')?.loseContext()
            }
        } catch { }
        // WebKit keeps the backing store of a detached canvas until it is resized to nothing
        canvas.width = 0
        canvas.height = 0
    }

    private onWebGLContextLoss (): void {
        this.releaseWebGLAddon()
        this.pendingRendererRecovery = true
        this.recoverRenderer()
    }

    /**
     * Recreate the WebGL renderer after a lost GPU context. A new context can
     * only be created on a visible, focused canvas, so this no-ops while the
     * tab is hidden and is retried on reactivation or window focus.
     */
    private recoverRenderer (): void {
        if (!this.pendingRendererRecovery || this.unloaded || this.webGLAddon || !this.canRecoverRenderer()) {
            return
        }
        this.pendingRendererRecovery = false
        if (this.rendererRecoveryBudget.trySpend()) {
            this.attachWebGLAddon()
        }
        // With the window's budget spent xterm stays on its DOM renderer until attempts age out.
        this.redraw()
    }

    private canRecoverRenderer (): boolean {
        const element = this.element
        if (!element || element.offsetParent === null || !document.hasFocus()) {
            return false
        }
        // Hidden tabs are parked off-screen, so offsetParent alone doesn't mean shown, and a
        // context created there may be evicted before the tab is ever seen
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
            && rect.left < window.innerWidth && rect.top < window.innerHeight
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
            this.queue(this.unloaded, () => this.programStatusAddon?.processExited())
            return
        }
        this.xterm.write('', () => this.programStatusAddon?.processExited())
    }

    override programStatusSeen (): void {
        if (!this.isXtermLoaded()) {
            // Never unloaded with a status shown; a reload reports its records afresh
            return
        }
        const addon = this.programStatusAddon
        for (const record of addon?.records ?? []) {
            if (record.state === 'done') {
                addon!.clear(record.id)
            }
        }
    }

    /** Grapheme clusters by default; Unicode 11 widths for hosts that count the old way */
    private applyUnicodeWidth (): void {
        const version = this.configService.store.terminal.unicodeWidth === '11' ? '11' : '15-graphemes'
        if (this.xterm.unicode.activeVersion !== version) {
            this.xterm.unicode.activeVersion = version
        }
    }

    private relayoutWebFonts (): void {
        const generation = ++this.webFontsGeneration
        this.webFonts.relayout().then(() => {
            if (this.disposed) {
                return
            }
            // relayout() ends by setting the family it read at the start, which may since have changed
            if (this.fontFamily && this.xterm.options.fontFamily !== this.fontFamily) {
                this.xterm.options.fontFamily = this.fontFamily
            }
            if (generation === this.webFontsGeneration) {
                this.webGLAddon?.clearTextureAtlas()
                this.xterm.refresh(0, this.xterm.rows - 1)
            }
        }, () => null)
    }

}

/** @hidden */
export class XTermWebGLFrontend extends XTermFrontend {
    protected enableWebGL = true
}
