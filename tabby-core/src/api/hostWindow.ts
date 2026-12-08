import { Observable, Subject } from 'rxjs'
import { Version } from '../reactive'

export abstract class HostWindowService {

    /**
     * Fired once the window is visible
     */
    get windowShown$ (): Observable<void> { return this.windowShown }

    /**
     * Fired when the window close button is pressed
     */
    get windowCloseRequest$ (): Observable<void> { return this.windowCloseRequest }
    get windowMoved$ (): Observable<void> { return this.windowMoved }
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
     * Bump after changing `_maximized` or fullscreen state; reactive getters
     * (`maximized`, and `isFullscreen` in implementations) track it.
     */
    protected windowState = new Version('window')

    abstract reload (): void
    abstract setTitle (title?: string): void
    abstract toggleFullscreen (): void
    abstract minimize (): void
    /** Async since Tauri has no synchronous IPC; see also [[maximized]] */
    async isMaximized (): Promise<boolean> {
        return this._maximized
    }

    abstract toggleMaximize (): void
    abstract close (): void

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    openDevTools (): void { }

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    bringToFront (): void { }

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    flashFrame (): void { }
}
