import { AsyncSubject, Observable, Subject } from 'rxjs'
import { _, Backend, WebSocketClose, WebSocketConnectOptions, WebSocketConnection } from 'tabby-core'

/** The parts of the page's `WebSocket` used here, so tests can pass Node's or a fake */
export interface PageWebSocket {
    binaryType: string
    readonly readyState: number
    readonly protocol: string
    onopen: ((ev: unknown) => void)|null
    onmessage: ((ev: { data: unknown }) => void)|null
    onerror: ((ev: unknown) => void)|null
    onclose: ((ev: { code: number, reason: string }) => void)|null
    send (data: string|Uint8Array): void
    close (code?: number, reason?: string): void
}

export type PageWebSocketFactory = new (url: string, protocols?: string|string[]) => PageWebSocket

const OPEN = 1

/** A connection over the page's own `WebSocket` (Tabby Web, the browser demo) */
export class PageWebSocketConnection implements WebSocketConnection {
    readonly message$: Observable<string|Uint8Array>
    readonly closed$: Observable<WebSocketClose>
    private messages = new Subject<string|Uint8Array>()
    private closed = new AsyncSubject<WebSocketClose>()

    private constructor (private socket: PageWebSocket) {
        this.message$ = this.messages.asObservable()
        this.closed$ = this.closed.asObservable()
    }

    get protocol (): string {
        return this.socket.protocol
    }

    static open (factory: PageWebSocketFactory, options: WebSocketConnectOptions): Promise<PageWebSocketConnection> {
        return new Promise((resolve, reject) => {
            const socket = new factory(options.url, options.protocols?.length ? options.protocols : undefined)
            socket.binaryType = 'arraybuffer'
            const connection = new PageWebSocketConnection(socket)
            let opened = false
            socket.onopen = () => {
                opened = true
                resolve(connection)
            }
            socket.onmessage = event => {
                const data = event.data
                if (typeof data === 'string') {
                    connection.messages.next(data)
                } else if (data instanceof ArrayBuffer) {
                    connection.messages.next(new Uint8Array(data))
                } else if (ArrayBuffer.isView(data)) {
                    connection.messages.next(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
                }
            }
            // Browsers keep the reason for a failed connection to themselves (the console has it)
            socket.onerror = () => {
                if (!opened) {
                    reject(new Error(_('The server refused the connection or could not be reached')))
                }
            }
            socket.onclose = event => {
                if (!opened) {
                    reject(new Error(_('The server refused the connection or could not be reached')))
                }
                connection.messages.complete()
                // 1006: no close frame, the connection just dropped
                connection.closed.next(event.code === 1006 ? { error: _('The connection was lost') } : { code: event.code, reason: event.reason })
                connection.closed.complete()
            }
        })
    }

    async send (data: string|Uint8Array): Promise<void> {
        if (this.socket.readyState === OPEN) {
            this.socket.send(data)
        }
    }

    async close (code?: number, reason?: string): Promise<void> {
        this.socket.close(code, reason)
    }
}

/** Whether the backend opens sockets natively (headers, pings, certificate options) */
export function hasNativeWebSockets (backend: Backend): boolean {
    return typeof backend.streams.openWebSocket === 'function'
}

export function openWebSocket (backend: Backend, options: WebSocketConnectOptions, factory?: PageWebSocketFactory): Promise<WebSocketConnection> {
    if (hasNativeWebSockets(backend)) {
        return backend.streams.openWebSocket!(options)
    }
    return PageWebSocketConnection.open(factory ?? (globalThis.WebSocket as unknown as PageWebSocketFactory), options)
}
