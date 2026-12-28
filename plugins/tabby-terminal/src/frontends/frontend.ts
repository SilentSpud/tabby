import type { Injector, TabStatus } from 'tabby-core'
import { Observable, Subject, AsyncSubject, ReplaySubject, BehaviorSubject } from 'rxjs'
import { BaseTerminalProfile, ResizeEvent } from '../api/interfaces'

/** Options of a scrollback search. `incremental` keeps the current match while the term still matches it. */
export interface SearchOptions {
    regex?: boolean
    wholeWord?: boolean
    caseSensitive?: boolean
    incremental?: true
}

/** Options of {@link Frontend.saveState}. */
export interface SaveStateOptions {
    /** For a terminal that continues elsewhere: the alternate screen, modes and full scrollback too */
    live?: boolean
}

/** The outcome of a search: the number of matches and, if known, the index of the current one. */
export interface SearchState {
    resultIndex?: number
    resultCount: number
}

/**
 * Extend to add support for a different VT frontend implementation
 */
export abstract class Frontend {
    enableResizing = true
    protected ready = new AsyncSubject<void>()
    protected title = new ReplaySubject<string>(1)
    protected alternateScreenActive = new BehaviorSubject<boolean>(false)
    protected mouseEvent = new Subject<MouseEvent>()
    protected bell = new Subject<void>()
    protected contentUpdated = new Subject<void>()
    protected input = new Subject<Uint8Array>()
    protected resize = new ReplaySubject<ResizeEvent>(1)
    protected dragOver = new Subject<DragEvent>()
    protected drop = new Subject<DragEvent>()
    protected destroyed = new Subject<void>()
    protected programStatus = new BehaviorSubject<TabStatus|null>(null)

    /** Completes once, when the terminal has been set up and can be used. */
    get ready$ (): Observable<void> { return this.ready }
    /** Window titles set by the running program; replays the latest. */
    get title$ (): Observable<string> { return this.title }
    /** Whether the alternate screen is in use; emits the current value on subscribe. */
    get alternateScreenActive$ (): Observable<boolean> { return this.alternateScreenActive }
    /** Raw mouse and wheel events from the terminal's host element. */
    get mouseEvent$ (): Observable<MouseEvent> { return this.mouseEvent }
    /** Emits when the program rings the bell. */
    get bell$ (): Observable<void> { return this.bell }
    /** Emits when the displayed content changes. */
    get contentUpdated$ (): Observable<void> { return this.contentUpdated }
    /** Bytes from the terminal to the session: typed input and the terminal's replies to the program. */
    get input$ (): Observable<Uint8Array> { return this.input }
    /** The terminal's size in cells whenever it changes; replays the latest. */
    get resize$ (): Observable<ResizeEvent> { return this.resize }
    /** Drag-over events on the terminal's host element. */
    get dragOver$ (): Observable<DragEvent> { return this.dragOver }
    /** Drop events on the terminal's host element. */
    get drop$ (): Observable<DragEvent> { return this.drop }
    /** Emits once from {@link destroy}. */
    get destroyed$ (): Observable<void> { return this.destroyed }
    /** What the program reports it is doing (OSC 7501), when the frontend shows that */
    get programStatus$ (): Observable<TabStatus|null> { return this.programStatus }

    constructor (protected injector: Injector) { }

    /** Emits {@link destroyed$} and completes all streams. Overrides release the terminal and call super. */
    destroy (): void {
        this.destroyed.next()
        for (const o of [
            this.ready,
            this.title,
            this.alternateScreenActive,
            this.mouseEvent,
            this.bell,
            this.contentUpdated,
            this.input,
            this.resize,
            this.dragOver,
            this.drop,
            this.destroyed,
        ]) {
            o.complete()
        }
    }

    /** The session ended: a program can no longer be working or waiting */
    programExited (): void { }

    /** The user looked at the tab: drop finished work they have now seen */
    programStatusSeen (): void { }

    /** Create the terminal inside `host` with the profile's settings, then complete {@link ready$}. The tab calls this once its view exists. */
    abstract attach (host: HTMLElement, profile: BaseTerminalProfile): Promise<void>
    /** Remove the listeners added to `host` by {@link attach}. Called when the tab is destroyed. */
    detach (host: HTMLElement): void { } // eslint-disable-line

    /** Return the selected text, or an empty string. */
    abstract getSelection (): string
    /** Put the current selection on the clipboard. */
    abstract copySelection (): void
    /** Select the whole buffer. */
    abstract selectAll (): void
    /** Remove the selection. */
    abstract clearSelection (): void
    /** Give the terminal keyboard focus. */
    abstract focus (): void
    /** Display session output, escape sequences included; resolve once the terminal has taken it, which the tab uses for backpressure. */
    abstract write (data: string): Promise<void>
    /** Erase the screen and scrollback. */
    abstract clear (): void
    /** Show the bell visually, for instance by shaking the terminal. */
    abstract visualBell (): void

    /** Scroll to the start of the scrollback. */
    abstract scrollToTop (): void
    /** Scroll by `amount` lines; negative goes back into history. */
    abstract scrollLines (amount: number): void
    /** Scroll by whole screens; negative goes back into history. */
    abstract scrollPages (pages: number): void
    /** Scroll to the newest output. */
    abstract scrollToBottom (): void

    /** Apply the current settings and the profile to an existing terminal. Called again whenever either changes. */
    abstract configure (profile: BaseTerminalProfile): void
    /** Set the font zoom in steps relative to the configured size; 0 is unzoomed. */
    abstract setZoom (zoom: number): void

    /** Select the next match of `term` and report the match count. */
    abstract findNext (term: string, searchOptions?: SearchOptions): SearchState
    /** Select the previous match of `term` and report the match count. */
    abstract findPrevious (term: string, searchOptions?: SearchOptions): SearchState
    /** Remove search highlights and return focus to the terminal. */
    abstract cancelSearch (): void

    /** `live`: for a terminal that continues elsewhere (another window), with the alternate screen and modes */
    abstract saveState (options?: SaveStateOptions): any
    /** Replay a string produced by {@link saveState} into the terminal. */
    abstract restoreState (state: string): void

    /** Resolves once everything written so far has reached the terminal */
    async waitForWrites (): Promise<void> { }

    /** Return whether the running program has enabled bracketed paste. */
    abstract supportsBracketedPaste (): boolean
    /** Return whether the alternate screen is in use right now. */
    abstract isAlternateScreenActive (): boolean

    /** Whether the running application has asked for mouse events */
    isMouseTrackingActive (): boolean {
        return false
    }

    /**
     * Reset terminal modes (mouse tracking, bracketed paste, cursor visibility, etc.)
     * Called on session reconnection to prevent stale modes from leaking
     */
    resetTerminalModes (): void { }
}
