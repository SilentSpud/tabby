import { Observable, Subject } from 'rxjs'
import { Version } from '../reactive'
import { Platform } from './hostApp'
import type { RecoveryToken } from './tabRecovery'
import type { IncomingTabTransfer, TabTransferResult, TabTransferTarget } from './tabTransfer'

/**
 * The window frame the app should lay itself out for: `appearance.frame`, except that a window
 * without an OS frame on Windows or Linux gets `thin` (drawn window buttons) instead of `native`,
 * so it is never left without buttons. `decorated` is {@link HostWindowService.decorated}.
 */
export function effectiveFrame (frame: string, platform: Platform, decorated: boolean|null): string {
    if (frame === 'native' && decorated === false && (platform === Platform.Windows || platform === Platform.Linux)) {
        return 'thin'
    }
    return frame
}

/** One of the three window control buttons. */
export type WindowButton = 'minimize' | 'maximize' | 'close'

/** A window button the app draws, in device pixels of the page (CSS pixels × `devicePixelRatio`) */
export interface WindowButtonRect {
    button: WindowButton
    x: number
    y: number
    width: number
    height: number
}

/** The window button under the mouse, and the one held down */
export interface WindowButtonState {
    hovered: WindowButton|null
    pressed: WindowButton|null
}

/** The window this UI runs in. Implemented by the platform adapter. */
export abstract class HostWindowService {

    /**
     * Fired once the window is visible
     */
    get windowShown$ (): Observable<void> { return this.windowShown }

    /**
     * Fired when the window close button is pressed
     */
    get windowCloseRequest$ (): Observable<void> { return this.windowCloseRequest }
    /** Emits when the window is moved. */
    get windowMoved$ (): Observable<void> { return this.windowMoved }
    /** Emits when the window gains focus. */
    get windowFocused$ (): Observable<void> { return this.windowFocused }

    protected windowShown = new Subject<void>()
    protected windowCloseRequest = new Subject<void>()
    protected windowMoved = new Subject<void>()
    protected windowFocused = new Subject<void>()

    abstract readonly isFullscreen: boolean

    /** Whether the window is maximized, kept current from window events (reactive) */
    get maximized (): boolean {
        this.windowState.track()
        return this._maximized
    }

    protected _maximized = false

    /**
     * Whether the OS draws a frame (title bar and buttons) around the window, or `null` if the
     * host can't tell (reactive). The app draws its own window buttons when this is `false`,
     * whatever `appearance.frame` says, so a frameless window always has buttons.
     */
    get decorated (): boolean|null {
        this.windowState.track()
        return this._decorated
    }

    protected _decorated: boolean|null = null

    /**
     * Where the app draws its window buttons, so the host can make them behave like the OS's own
     * (on Windows 11: snap layouts over maximize). `owner` keeps several sets apart; an empty list
     * removes its set. Where the host does this, mouse input on the buttons goes to the host,
     * which performs the action and reports {@link windowButtonState$} instead.
     */
    setWindowButtons (owner: object, buttons: WindowButtonRect[]): void { } // eslint-disable-line @typescript-eslint/no-unused-vars

    /** Hover and press state of the buttons given to {@link setWindowButtons}, where the host tracks them */
    get windowButtonState$ (): Observable<WindowButtonState> { return this.windowButtonState }
    protected windowButtonState = new Subject<WindowButtonState>()

    /**
     * Bump after changing `_maximized` or fullscreen state; reactive getters
     * (`maximized`, and `isFullscreen` in implementations) track it.
     */
    protected windowState = new Version('window')

    /** Reload the window's page. */
    abstract reload (): void
    /** Set the OS window title; without an argument, the app's name. */
    abstract setTitle (title?: string): void
    /** Enter or leave fullscreen. */
    abstract toggleFullscreen (): void
    /** Minimize the window, or hide it to the tray if the user asked for that. */
    abstract minimize (): void
    /** Async since Tauri has no synchronous IPC; see also {@link maximized} */
    async isMaximized (): Promise<boolean> {
        return this._maximized
    }

    /** Maximize the window, or restore it. */
    abstract toggleMaximize (): void
    /** Close the window without asking; confirmations happen before this is called. */
    abstract close (): void

    /**
     * Hide the window to the tray instead of minimising or closing it, when the user asked for
     * that (`minimizeToTray`) and the host has a tray. Resolves to whether it did.
     */
    async hideToTray (): Promise<boolean> {
        return false
    }

    /** Toggle the web developer tools, where the host has them. */
    openDevTools (): void { }

    /** Show and focus the window. */
    bringToFront (): void { }

    /** Ask for the user's attention while the window is unfocused. */
    flashFrame (): void { }

    /** Tabs were sent to this window: {@link takeIncomingTabs} has them */
    get incomingTabs$ (): Observable<void> { return this.incomingTabs }
    /** The outcome of tabs this window sent ({@link sendTab}) */
    get tabTransferResult$ (): Observable<TabTransferResult> { return this.tabTransferResult }

    protected incomingTabs = new Subject<void>()
    protected tabTransferResult = new Subject<TabTransferResult>()

    /** Whether tabs can move between windows; the other tab transfer methods need it */
    get supportsTabTransfer (): boolean {
        return false
    }

    /** The other windows */
    async getTabTransferTargets (): Promise<TabTransferTarget[]> {
        return []
    }

    /** The other window under the mouse cursor, or null (also where the host can't tell) */
    async findWindowAtCursor (): Promise<string|null> {
        return null
    }

    /**
     * Hands a tab's transfer token to window `target`, or to a new window opened at the mouse
     * cursor. Resolves to the id {@link tabTransferResult$} reports on
     */
    async sendTab (target: string|null, token: RecoveryToken): Promise<number> { // eslint-disable-line @typescript-eslint/no-unused-vars
        throw new Error('Tabs cannot move between windows here')
    }

    /** Withdraws a sent tab the target hasn't taken yet; false once taken (wait for the result) */
    async cancelTabTransfer (id: number): Promise<boolean> { // eslint-disable-line @typescript-eslint/no-unused-vars
        return true
    }

    /** Collects the tabs sent here since the last call. */
    async takeIncomingTabs (): Promise<IncomingTabTransfer[]> {
        return []
    }

    /** Reports to the sending window whether an incoming tab was recreated */
    async finishTabTransfer (id: number, ok: boolean, error?: string): Promise<void> { } // eslint-disable-line @typescript-eslint/no-unused-vars
}
