import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import { Subject, Observable, Subscription } from 'rxjs'
import { Backend, Injector, LogService, TranslateService, WebSocketClose, WebSocketConnection, stringToBytes } from 'tabby-core'
import { BaseSession, InputProcessor, TerminalStreamProcessor } from 'tabby-terminal'
import { buildConnection, WebSocketProfile } from './api'
import { WebSocketCredentialService } from './credentials'
import { Outgoing, WebSocketProtocol } from './protocols'
import { hasNativeWebSockets, openWebSocket, PageWebSocketFactory } from './transport'
import { describeWebSocketUrl, validateWebSocketUrl } from './url'

const CONNECT_TIMEOUT_MS = 30000

/** A title can't be allowed to end its own OSC sequence */
function stripControl (text: string): string {
    return [...text].filter(c => c.charCodeAt(0) >= 0x20 && c !== '\x7f').join('')
}

/** Why a connection ended, for the terminal: the close frame's code and reason, or the error */
export function describeClose (close: WebSocketClose): string {
    if (close.error) {
        return close.error
    }
    if (close.code === undefined || close.code === 1000 || close.code === 1005) {
        return close.reason ? close.reason : ''
    }
    return close.reason ? `${close.code}: ${close.reason}` : String(close.code)
}

export class WebSocketSession extends BaseSession {
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }

    private serviceMessage = new Subject<string>()
    private connection: WebSocketConnection|null = null
    private protocol: WebSocketProtocol|null = null
    private subscriptions: Subscription[] = []
    private backend: Backend
    private credentials: WebSocketCredentialService
    private translate: TranslateService
    private streamProcessor: TerminalStreamProcessor
    private columns = 80
    private rows = 24
    private ended = false

    constructor (
        injector: Injector,
        public profile: WebSocketProfile,
        /** Tests pass Node's `WebSocket` here */
        private pageWebSocket?: PageWebSocketFactory,
    ) {
        super(injector.get(LogService).create(`websocket-${describeWebSocketUrl(profile.options.url)}`))
        this.backend = injector.get(Backend)
        this.credentials = injector.get(WebSocketCredentialService)
        this.translate = injector.get(TranslateService)
        this.streamProcessor = new TerminalStreamProcessor(profile.options)
        this.middleware.push(this.streamProcessor)
        this.middleware.push(new InputProcessor(profile.options.input))
        this.setLoginScriptsOptions(profile.options)
    }

    async start (): Promise<void> {
        const url = this.profile.options.url ?? ''
        this.emitServiceMessage(this.translate.instant('Connecting to {url}', { url: describeWebSocketUrl(url) }))

        let connection: WebSocketConnection
        let shownProtocols: string[]
        try {
            const invalid = validateWebSocketUrl(url)
            if (invalid) {
                throw new Error(this.translate.instant(invalid))
            }
            const credential = await this.credentials.load(url)
            const native = hasNativeWebSockets(this.backend)
            let built: ReturnType<typeof buildConnection>
            try {
                built = buildConnection(this.profile.options, credential, native)
            } catch (e) {
                throw new Error(this.translate.instant(e.message), { cause: e })
            }
            this.protocol = built.protocol
            shownProtocols = built.shownProtocols
            connection = await openWebSocket(this.backend, { ...built.connect, timeoutMs: CONNECT_TIMEOUT_MS }, this.pageWebSocket)
            // The tab closed while this connected
            if (this.ended) {
                connection.close(1000).catch(() => null)
                return
            }
            this.connection = connection
        } catch (err) {
            this.emitServiceMessage(colors.bgRed.black(' X ') + ' ' + this.translate.instant('Connection failed: {error}', { error: this.translate.instant(err.message ?? String(err)) }))
            this.destroy()
            throw err
        }

        this.subscriptions.push(connection.message$.subscribe(message => this.onMessage(message)))
        this.subscriptions.push(connection.closed$.subscribe(close => {
            const reason = describeClose(close)
            if (close.error) {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ' ' + this.translate.instant('Connection error: {error}', { error: this.translate.instant(reason) }))
            } else {
                this.emitServiceMessage(reason
                    ? this.translate.instant('Connection closed ({reason})', { reason })
                    : this.translate.instant('Connection closed'))
            }
            this.destroy()
        }))

        // Servers echo a credential offered as a subprotocol, which must stay out of the terminal and log
        const negotiated = connection.protocol && shownProtocols.includes(connection.protocol) ? connection.protocol : null
        this.emitServiceMessage(negotiated
            ? this.translate.instant('Connected ({protocol})', { protocol: negotiated })
            : this.translate.instant('Connected'))
        this.open = true
        for (const message of this.protocol!.handshake(this.columns, this.rows)) {
            this.send(message)
        }
        setTimeout(() => this.streamProcessor.start())
        this.loginScriptProcessor?.executeUnconditionalScripts()
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    resize (columns: number, rows: number): void {
        if (!columns || !rows || (columns === this.columns && rows === this.rows)) {
            return
        }
        this.columns = columns
        this.rows = rows
        if (this.open) {
            const message = this.protocol?.encodeResize(columns, rows)
            if (message) {
                this.send(message)
            }
        }
    }

    write (data: Uint8Array): void {
        if (this.protocol && this.open) {
            this.send(this.protocol.encodeInput(data))
        }
    }

    kill (_signal?: string): void {
        for (const s of this.subscriptions) {
            s.unsubscribe()
        }
        this.subscriptions = []
        this.connection?.close(1000).catch(() => null)
        this.connection = null
    }

    async destroy (): Promise<void> {
        this.ended = true
        this.streamProcessor.close()
        this.serviceMessage.complete()
        this.kill()
        await super.destroy()
    }

    async getChildProcesses (): Promise<any[]> {
        return []
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill()
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }

    private onMessage (message: string|Uint8Array) {
        const incoming = this.protocol!.decode(message)
        if (incoming.output?.length) {
            this.emitOutput(incoming.output)
        }
        if (incoming.title !== undefined) {
            // As an OSC 0, so the tab title follows the way it does for any other program
            this.emitOutput(stringToBytes(`\x1b]0;${stripControl(incoming.title)}\x07`))
        }
        if (incoming.status) {
            this.emitServiceMessage(incoming.status.success
                ? this.translate.instant('The command finished')
                : this.translate.instant('The command failed: {error}', { error: incoming.status.message }))
        }
    }

    private send (message: Outgoing) {
        this.connection?.send(message).catch(error => this.logger.warn('Write failed:', error))
    }
}
