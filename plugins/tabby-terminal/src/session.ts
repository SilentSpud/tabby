import { Observable, Subject } from 'rxjs'
import { Logger, Version, asPlainBytes, bytesToString, concatBytes, stringToBytes } from 'tabby-core'
import { LoginScriptProcessor, LoginScriptsOptions } from './middleware/loginScriptProcessing'
import { OSCProcessor } from './middleware/oscProcessing'
import { SessionMiddlewareStack } from './api/middleware'

/** A stream that takes credit for consumed output (`BackendStream.ack`) */
export interface AckableStream {
    /** Reports that `bytes` of output were consumed, letting the producer send more. */
    ack (bytes: number): void
}

/** Output kept for a session whose terminal hasn't been shown yet (tab never focused) */
const MAX_INITIAL_DATA_BUFFER = 8 * 1024 * 1024

/**
 * A session object for a {@link BaseTerminalTabComponent}
 * Extend this to implement custom I/O and process management for your terminal tab
 */
export abstract class BaseSession {
    /**
     * Whether the session is running. Reactive: reading it inside a Solid
     * computation (a view) re-runs when it changes.
     */
    get open (): boolean { this.openVersion.track(); return this._open }
    set open (value: boolean) {
        if (this._open !== value) {
            this._open = value
            this.openVersion.bump()
        }
    }

    private _open = false
    private openVersion = new Version('session.open')
    readonly oscProcessor = new OSCProcessor()
    readonly middleware = new SessionMiddlewareStack()
    protected output = new Subject<string>()
    protected binaryOutput = new Subject<Uint8Array>()
    protected closed = new Subject<void>()
    protected destroyed = new Subject<void>()
    protected loginScriptProcessor: LoginScriptProcessor | null = null
    protected reportedCWD?: string
    private initialDataBuffer: Uint8Array[] = []
    private initialDataBufferLength = 0
    private initialDataBufferTruncated = false
    private initialDataBufferReleased = false
    private middlewarePressure = false
    private terminalPressure = false
    private heldAcks = new Map<AckableStream, number>()

    /** Session output after the middleware chain, decoded to text. Output that arrives before the terminal is shown is held until then. */
    get output$ (): Observable<string> { return this.output }
    /** The same output as {@link output$}, as bytes. */
    get binaryOutput$ (): Observable<Uint8Array> { return this.binaryOutput }
    /** Emits when an open session is destroyed, ahead of {@link destroyed$}. */
    get closed$ (): Observable<void> { return this.closed }
    /** Emits when an open session is destroyed, after {@link closed$} and before the process is killed. */
    get destroyed$ (): Observable<void> { return this.destroyed }

    constructor (protected logger: Logger) {
        this.middleware.push(this.oscProcessor)
        this.oscProcessor.cwdReported$.subscribe(cwd => {
            this.reportedCWD = cwd
        })

        this.middleware.outputToTerminal$.subscribe(data => {
            if (!this.initialDataBufferReleased) {
                // Collect chunks instead of concatenating per chunk (O(n^2), and unbounded for a
                // tab that is never focused). Keep only the newest output - the terminal keeps
                // just its scrollback anyway. PTY chunks start on UTF-8 boundaries, so dropping
                // whole chunks from the front can't split a character.
                this.initialDataBuffer.push(data)
                this.initialDataBufferLength += data.length
                while (this.initialDataBufferLength > MAX_INITIAL_DATA_BUFFER && this.initialDataBuffer.length > 1) {
                    this.initialDataBufferLength -= this.initialDataBuffer.shift()!.length
                    this.initialDataBufferTruncated = true
                }
            } else {
                this.output.next(bytesToString(data))
                this.binaryOutput.next(data)
            }
        })

        this.middleware.outputToSession$.subscribe(data => this.write(data))

        this.middleware.backpressure$.subscribe(on => {
            this.middlewarePressure = on
            this.updateAckHold()
        })
    }

    /**
     * The terminal is behind on parsing this session's output: hold back credit, as a middleware
     * asking for backpressure does, until it catches up
     */
    setTerminalBackpressure (on: boolean): void {
        this.terminalPressure = on
        this.updateAckHold()
    }

    private get holdingAcks (): boolean {
        return this.middlewarePressure || this.terminalPressure
    }

    private updateAckHold (): void {
        if (!this.holdingAcks) {
            this.releaseAcks()
        }
    }

    /**
     * Credits `stream` with `bytes` of consumed output, or keeps the credit while a middleware
     * asks for backpressure: the backend then stops reading and the sender has to wait
     */
    protected ackOutput (stream: AckableStream, bytes: number): void {
        if (this.holdingAcks) {
            this.heldAcks.set(stream, (this.heldAcks.get(stream) ?? 0) + bytes)
        } else {
            stream.ack(bytes)
        }
    }

    private releaseAcks (): void {
        const held = [...this.heldAcks]
        this.heldAcks.clear()
        for (const [stream, bytes] of held) {
            stream.ack(bytes)
        }
    }

    /** Sends input through the middleware chain, which ends in {@link write}. */
    feedFromTerminal (data: Uint8Array): void {
        this.middleware.feedFromTerminal(data)
    }

    /** Implementations call this with raw bytes received from the process or connection; they pass through the middleware chain to the terminal. */
    protected emitOutput (data: Uint8Array): void {
        this.middleware.feedFromSession(asPlainBytes(data))
    }

    /** Emits the output held back so far and lets later output flow directly. The tab calls it once the terminal is ready; repeat calls do nothing. */
    releaseInitialDataBuffer (): void {
        if (this.initialDataBufferReleased) {
            return
        }
        this.initialDataBufferReleased = true
        if (this.initialDataBufferTruncated) {
            this.logger.warn(`Output buffered before the terminal was shown exceeded ${MAX_INITIAL_DATA_BUFFER} bytes; older output was dropped`)
        }
        const data = concatBytes([
            ...this.initialDataBufferTruncated ? [stringToBytes('\x1b[0m[... earlier output dropped ...]\r\n')] : [],
            ...this.initialDataBuffer,
        ])
        this.initialDataBuffer = []
        this.initialDataBufferLength = 0
        this.output.next(bytesToString(data))
        this.binaryOutput.next(data)
    }

    /** Installs the profile's login scripts in the middleware chain, replacing any set earlier. */
    setLoginScriptsOptions (options: LoginScriptsOptions): void {
        const newProcessor = new LoginScriptProcessor(this.logger, options)
        if (this.loginScriptProcessor) {
            this.middleware.replace(this.loginScriptProcessor, newProcessor)
        } else {
            this.middleware.push(newProcessor)
        }
        this.loginScriptProcessor = newProcessor
    }

    private destroying = false

    /**
     * Holds the session's output for the window it is moving to and resolves once everything
     * sent before the hold reached this window. Sessions that can't move throw
     */
    async hold (): Promise<void> {
        throw new Error('This session cannot move to another window')
    }

    /** Takes a held session back (the move failed) */
    async resume (): Promise<void> { }

    /** Drop the session's resources without ending them: the session lives on elsewhere */
    protected releaseResources (): void { }

    /**
     * The session continues in another window: let go of it without closing or killing anything.
     * Unlike {@link destroy} this emits neither `closed$` nor `destroyed$`
     */
    release (): void {
        if (this.destroying) {
            return
        }
        this.destroying = true
        // The window taking the stream over starts with fresh credit
        this.heldAcks.clear()
        this.releaseResources()
        this.open = false
        this.middleware.close()
        this.closed.complete()
        this.destroyed.complete()
        this.output.complete()
        this.binaryOutput.complete()
    }

    /** Output buffered for a terminal that was never shown, or null once it was */
    peekUnshownOutput (): string|null {
        if (this.initialDataBufferReleased) {
            return null
        }
        return bytesToString(concatBytes(this.initialDataBuffer))
    }

    /** Ends the session: emits {@link closed$} and {@link destroyed$} if it was open, kills the process and completes all streams. Later calls do nothing. */
    async destroy (): Promise<void> {
        // closed$ subscribers can call destroy() again synchronously - closing a local tab
        // runs LocalTerminalTabComponent.ngOnDestroy() -> session.destroy(). That inner call
        // used to complete destroyed$ before this call emitted it, so destroyed$ subscribers
        // (e.g. the local session's pty.unsubscribeAll()) never ran and every closed session
        // stayed reachable through its PTY IPC listeners.
        if (this.destroying) {
            return
        }
        this.destroying = true
        if (this.open) {
            this.logger.info('Destroying')
            this.open = false
            this.closed.next()
            this.destroyed.next()
            await this.gracefullyKillProcess()
        }
        this.setTerminalBackpressure(false)
        this.middleware.close()
        this.closed.complete()
        this.destroyed.complete()
        this.output.complete()
        this.binaryOutput.complete()
    }

    /** Start the process or connection, set {@link open} to true and pass its output to {@link emitOutput}. Called by the tab that owns the session. */
    abstract start (options: unknown): Promise<void>
    /** Tell the process or remote side the new terminal size. Called when the tab's terminal changes size. */
    abstract resize (columns: number, rows: number): void
    /** Send bytes to the process or connection. Receives input after the middleware chain; do not call it in place of {@link feedFromTerminal}. */
    abstract write (data: Uint8Array): void
    /** End the process or connection at once, with `signal` where the implementation supports signals. */
    abstract kill (signal?: string): void
    /** Ask the process to exit, escalating if needed. Awaited by {@link destroy} for an open session. */
    abstract gracefullyKillProcess (): Promise<void>
    /** Return whether {@link getWorkingDirectory} can currently be expected to give a result. */
    abstract supportsWorkingDirectory (): boolean
    /** Resolve to the current directory of the session's shell, or null when unknown. */
    abstract getWorkingDirectory (): Promise<string|null>
}
