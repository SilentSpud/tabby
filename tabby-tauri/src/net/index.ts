/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/unified-signatures, @typescript-eslint/init-declarations -- Node `net` overloads */
/**
 * A Node `net`-like API over `crates/tabby-net`, covering what Tabby uses:
 * telnet (`tabby-telnet/src/session.ts`), SSH forwards, X11 and the forward bridge
 * (`tabby-ssh/src/session/*.ts`).
 *
 * Supported: `Socket` (`connect`, `write`, `end`, `destroy`, `pause`/`resume`, `allowHalfOpen`,
 * `writableEnded`/`writableFinished`, address fields; events `connect`, `ready`, `data`, `end`,
 * `finish`, `drain`, `error`, `close`), `Server` (`listen`, `close`, `address`; events
 * `listening`, `connection`, `error`, `close`), `createConnection`/`connect`, `createServer`,
 * and `createSocksServer` (SOCKS5 server for dynamic forwards, replacing `@luminati-io/socksv5`).
 *
 * Not supported: encodings other than UTF-8, `setEncoding`, `readable`/`read()`, timeouts,
 * IPC/pipes on Windows, `server.getConnections`.
 */
import { getIPC } from '../ipc'
import { StreamClient, StreamClosedError } from '../streamClient'
import { EventEmitter } from './events'

/** `write()` returns false above this many bytes in flight. */
const HIGH_WATER_MARK = 1024 * 1024

/** A `{ kind, message }` error from Rust (CONTRACTS.md §2), with the kind as a Node-style `code` */
export class NetError extends Error {
    code: string

    constructor (public kind: string, message: string) {
        super(message)
        this.name = 'NetError'
        this.code = kind
    }
}

export function toError (error: unknown): Error {
    if (error instanceof Error) {
        return error
    }
    if (error && typeof error === 'object' && 'message' in error) {
        const e = error as { kind?: string, message: string }
        return new NetError(e.kind ?? 'unknown', e.message)
    }
    return new Error(String(error))
}

async function invoke<T> (cmd: string, args: Record<string, unknown>): Promise<T> {
    try {
        return await getIPC().invoke<T>(cmd, args)
    } catch (error) {
        throw toError(error)
    }
}

/** Output bytes as a `Buffer` view while the Buffer polyfill is around (callers use Buffer methods) */
function wrapBytes (bytes: Uint8Array): Uint8Array {
    const B = (globalThis as any).Buffer
    return B ? B.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes
}

function toBytes (data: string | Uint8Array | ArrayBuffer, encoding?: string): Uint8Array {
    if (typeof data === 'string') {
        if (encoding && !['utf8', 'utf-8'].includes(encoding.toLowerCase())) {
            throw new Error(`Unsupported encoding: ${encoding}`)
        }
        return new TextEncoder().encode(data)
    }
    if (data instanceof Uint8Array) {
        return data
    }
    return new Uint8Array(data)
}

export type SocketConnectOpts =
    | { port: number, host?: string, timeout?: number }
    | { path: string }

export interface SocketOptions {
    allowHalfOpen?: boolean
}

export interface AddressInfo {
    address: string
    port: number
    family: string
}

interface ConnectResult {
    id: number
    remoteAddress?: string
    remotePort?: number
    localAddress?: string
    localPort?: number
}

const END = Symbol('end')

function family (address?: string): string {
    return address?.includes(':') ? 'IPv6' : 'IPv4'
}

export class Socket extends EventEmitter {
    remoteAddress?: string
    remotePort?: number
    remoteFamily?: string
    localAddress?: string
    localPort?: number
    allowHalfOpen: boolean
    connecting = false
    destroyed = false
    writableEnded = false
    writableFinished = false
    readableEnded = false
    bytesRead = 0
    bytesWritten = 0

    private handle: StreamClient | null = null
    private queue: (Uint8Array | typeof END)[] = []
    /** `null` until a `data` listener, `resume()` or `pause()` decides, as in Node. */
    private flowing: boolean | null = null
    private flushScheduled = false
    private writesInFlight = 0
    private needDrain = false
    private hadError = false
    private remoteClosed = false
    private closeEmitted = false

    constructor (options?: SocketOptions) {
        super()
        this.allowHalfOpen = options?.allowHalfOpen ?? false
    }

    get pending (): boolean {
        return (this.handle?.id ?? null) === null
    }

    get readyState (): string {
        if (this.connecting) {
            return 'opening'
        }
        if (this.destroyed) {
            return 'closed'
        }
        if (this.readableEnded) {
            return this.writableEnded ? 'closed' : 'writeOnly'
        }
        return this.writableEnded ? 'readOnly' : 'open'
    }

    connect (options: SocketConnectOpts, connectionListener?: () => void): this
    connect (port: number, host?: string, connectionListener?: () => void): this
    connect (port: number, connectionListener?: () => void): this
    connect (path: string, connectionListener?: () => void): this
    connect (...args: any[]): this {
        let target: Record<string, unknown>
        let listener: (() => void) | undefined
        if (typeof args[0] === 'object') {
            const o = args[0] as Record<string, any>
            target = o.path !== undefined
                ? { path: o.path }
                : { host: o.host ?? 'localhost', port: Number(o.port), timeoutMs: o.timeout }
            listener = args[1]
        } else if (typeof args[0] === 'string' && isNaN(Number(args[0]))) {
            target = { path: args[0] }
            listener = args[1]
        } else {
            const host = typeof args[1] === 'string' ? args[1] : 'localhost'
            target = { host, port: Number(args[0]) }
            listener = typeof args[1] === 'function' ? args[1] : args[2]
        }
        if (listener) {
            this.once('connect', listener)
        }
        this.connecting = true
        const handle = this.createHandle()
        invoke<ConnectResult>('tcp_connect', {
            ...target,
            onData: handle.dataChannel,
            onEvent: handle.eventChannel,
        }).then(result => {
            this.setAddresses(result)
            handle.attach(result.id)
            this.connecting = false
            if (this.destroyed) {
                return
            }
            this.emit('connect')
            this.emit('ready')
        }, error => {
            handle.fail()
            this.connecting = false
            this.destroy(toError(error))
        })
        return this
    }

    /** @internal A connection accepted by a {@link Server}. */
    static accepted (pendingId: number, remoteAddress: string, remotePort: number, options?: SocketOptions): Socket {
        const socket = new Socket(options)
        socket.remoteAddress = remoteAddress
        socket.remotePort = remotePort
        socket.remoteFamily = family(remoteAddress)
        const handle = socket.createHandle()
        invoke<{ id: number }>('tcp_accept', {
            pendingId,
            onData: handle.dataChannel,
            onEvent: handle.eventChannel,
        }).then(result => handle.attach(result.id), error => {
            handle.fail()
            socket.destroy(toError(error))
        })
        return socket
    }

    write (data: string | Uint8Array, encoding?: string | ((error?: Error) => void), callback?: (error?: Error) => void): boolean {
        if (typeof encoding === 'function') {
            callback = encoding
            encoding = undefined
        }
        if (this.writableEnded || this.destroyed || !this.handle) {
            const error: any = new Error(this.handle ? 'write after end' : 'This socket is not connected')
            error.code = this.handle ? 'ERR_STREAM_WRITE_AFTER_END' : 'ENOTCONN'
            queueMicrotask(() => {
                callback?.(error)
                this.emit('error', error)
            })
            return false
        }
        const bytes = toBytes(data, encoding)
        this.writesInFlight += bytes.byteLength
        this.bytesWritten += bytes.byteLength
        this.handle.write(bytes).then(() => {
            this.writesInFlight -= bytes.byteLength
            callback?.()
            if (this.needDrain && this.writesInFlight < HIGH_WATER_MARK) {
                this.needDrain = false
                this.emit('drain')
            }
        }, (e: unknown) => {
            this.writesInFlight -= bytes.byteLength
            const error = e instanceof StreamClosedError
                ? new NetError('EPIPE', 'This socket has been ended by the other party')
                : toError(e)
            callback?.(error)
            this.destroy(error)
        })
        const ok = this.writesInFlight < HIGH_WATER_MARK
        if (!ok) {
            this.needDrain = true
        }
        return ok
    }

    end (data?: string | Uint8Array | (() => void), encoding?: string | (() => void), callback?: () => void): this {
        if (typeof data === 'function') {
            callback = data
            data = undefined
        } else if (typeof encoding === 'function') {
            callback = encoding
            encoding = undefined
        }
        if (data !== undefined) {
            this.write(data, encoding as string | undefined)
        }
        if (this.writableEnded || this.destroyed || !this.handle) {
            if (callback) {
                queueMicrotask(callback)
            }
            return this
        }
        this.writableEnded = true
        this.handle.end().then(() => {
            this.writableFinished = true
            this.emit('finish')
            callback?.()
        }, (error: unknown) => {
            if (!(error instanceof StreamClosedError)) {
                this.destroy(toError(error))
            }
        })
        return this
    }

    destroy (error?: Error): this {
        if (this.destroyed) {
            return this
        }
        this.destroyed = true
        this.hadError ||= !!error
        this.handle?.close().catch(() => undefined)
        queueMicrotask(() => {
            if (error) {
                this.emit('error', error)
            }
            this.emitClose()
        })
        return this
    }

    pause (): this {
        this.flowing = false
        return this
    }

    resume (): this {
        this.flowing = true
        this.scheduleFlush()
        return this
    }

    isPaused (): boolean {
        return this.flowing === false
    }

    address (): AddressInfo | Record<string, never> {
        if (this.localAddress === undefined || this.localPort === undefined) {
            return {}
        }
        return { address: this.localAddress, port: this.localPort, family: family(this.localAddress) }
    }

    setNoDelay (): this {
        // Rust enables TCP_NODELAY on every socket.
        return this
    }

    setKeepAlive (): this {
        return this
    }

    ref (): this {
        return this
    }

    unref (): this {
        return this
    }

    protected listenerAdded (event: string): void {
        if (event === 'data' && this.flowing === null) {
            this.flowing = true
            this.scheduleFlush()
        }
    }

    private createHandle (): StreamClient {
        this.handle = new StreamClient(getIPC(), {
            data: chunk => {
                const bytes = wrapBytes(chunk)
                this.bytesRead += bytes.byteLength
                this.queue.push(bytes)
                this.scheduleFlush()
            },
            event: message => {
                switch (message.event) {
                    case 'end':
                        this.queue.push(END)
                        this.scheduleFlush()
                        break
                    case 'error':
                        this.hadError = true
                        this.emit('error', toError(message.data ?? { message: 'Stream error' }))
                        break
                    case 'closed':
                        this.remoteClosed = true
                        this.scheduleFlush()
                        break
                }
            },
        })
        return this.handle
    }

    private setAddresses (result: ConnectResult): void {
        this.remoteAddress = result.remoteAddress
        this.remotePort = result.remotePort
        this.remoteFamily = result.remoteAddress ? family(result.remoteAddress) : undefined
        this.localAddress = result.localAddress
        this.localPort = result.localPort
    }

    private scheduleFlush (): void {
        if (this.flushScheduled) {
            return
        }
        this.flushScheduled = true
        queueMicrotask(() => {
            this.flushScheduled = false
            this.flush()
        })
    }

    private flush (): void {
        while (this.flowing && this.queue.length && !this.closeEmitted) {
            const item = this.queue.shift()!
            if (item === END) {
                this.readableEnded = true
                this.emit('end')
                if (!this.allowHalfOpen) {
                    this.end()
                }
            } else {
                this.emit('data', item)
                this.handle?.ack(item.byteLength)
            }
        }
        if (this.remoteClosed && (!this.queue.length || this.destroyed)) {
            this.emitClose()
        }
    }

    private emitClose (): void {
        if (this.closeEmitted) {
            return
        }
        this.closeEmitted = true
        this.destroyed = true
        this.emit('close', this.hadError)
    }
}

export interface ListenOptions {
    port?: number
    host?: string
}

export interface SocksConnectionInfo {
    srcAddr: string
    srcPort: number
    dstAddr: string
    dstPort: number
}

/** `accept()` sends the SOCKS success reply and returns the socket; `reject()` refuses it. */
export type SocksConnectionHandler = (info: SocksConnectionInfo, accept: () => Socket, reject: () => void) => void

interface ListenerEventMessage {
    event: 'connection' | 'error' | 'closed'
    data?: {
        pendingId: number
        remoteAddress: string
        remotePort: number
        targetAddress?: string
        targetPort?: number
        message?: string
    }
}

export class Server extends EventEmitter {
    listening = false
    private listenerId: number | null = null
    private bound: AddressInfo | null = null
    private closing = false

    constructor (
        connectionListener?: (socket: Socket) => void,
        private options: SocketOptions & { protocol?: 'tcp' | 'socks5', socksHandler?: SocksConnectionHandler } = {},
    ) {
        super()
        if (connectionListener) {
            this.on('connection', connectionListener)
        }
    }

    listen (options: ListenOptions, listeningListener?: () => void): this
    listen (port?: number, host?: string, listeningListener?: () => void): this
    listen (port?: number, listeningListener?: () => void): this
    listen (...args: any[]): this {
        let port = 0
        let host: string | undefined
        let listener: (() => void) | undefined
        if (typeof args[0] === 'object' && args[0] !== null) {
            port = Number(args[0].port ?? 0)
            host = args[0].host
            listener = args[1]
        } else {
            port = Number(args[0] ?? 0)
            if (typeof args[1] === 'string') {
                host = args[1]
                listener = args[2]
            } else {
                listener = args[1]
            }
        }
        if (listener) {
            this.once('listening', listener)
        }
        const channel = new (getIPC().Channel)<ListenerEventMessage>(message => this.onListenerEvent(message))
        invoke<{ listenerId: number, host: string, port: number }>('tcp_listen', {
            host: host ?? '127.0.0.1',
            port,
            protocol: this.options.protocol ?? 'tcp',
            onConnection: channel,
        }).then(result => {
            this.listenerId = result.listenerId
            this.bound = { address: result.host, port: result.port, family: family(result.host) }
            if (this.closing) {
                this.closeListener()
                return
            }
            this.listening = true
            this.emit('listening')
        }, error => this.emit('error', toError(error)))
        return this
    }

    address (): AddressInfo | null {
        return this.listening ? this.bound : null
    }

    close (callback?: (error?: Error) => void): this {
        if (callback) {
            this.once('close', callback)
        }
        this.closing = true
        if (this.listenerId !== null) {
            this.closeListener()
        }
        return this
    }

    private closeListener (): void {
        const id = this.listenerId!
        this.listenerId = null
        this.listening = false
        invoke('tcp_unlisten', { listenerId: id })
            .catch(() => undefined)
            .then(() => this.emit('close'))
    }

    private onListenerEvent (message: ListenerEventMessage): void {
        if (message.event === 'error') {
            this.emit('error', new Error(message.data?.message ?? 'Listener error'))
            return
        }
        if (message.event !== 'connection' || !message.data) {
            return
        }
        const { pendingId, remoteAddress, remotePort, targetAddress, targetPort } = message.data
        const socketOptions = { allowHalfOpen: this.options.allowHalfOpen }
        if (this.options.protocol === 'socks5') {
            let decided = false
            const accept = () => {
                if (decided) {
                    throw new Error('This connection was already accepted or rejected')
                }
                decided = true
                return Socket.accepted(pendingId, remoteAddress, remotePort, socketOptions)
            }
            const reject = () => {
                if (decided) {
                    return
                }
                decided = true
                invoke('tcp_reject', { pendingId }).catch(() => undefined)
            }
            this.options.socksHandler?.({
                srcAddr: remoteAddress,
                srcPort: remotePort,
                dstAddr: targetAddress ?? '',
                dstPort: targetPort ?? 0,
            }, accept, reject)
            return
        }
        this.emit('connection', Socket.accepted(pendingId, remoteAddress, remotePort, socketOptions))
    }
}

export function createServer (connectionListener?: (socket: Socket) => void): Server
export function createServer (options: SocketOptions, connectionListener?: (socket: Socket) => void): Server
export function createServer (...args: any[]): Server {
    if (typeof args[0] === 'object' && args[0] !== null) {
        return new Server(args[1], { allowHalfOpen: args[0].allowHalfOpen })
    }
    return new Server(args[0])
}

/** A SOCKS5 server (no auth, CONNECT), as `socksv5.createServer` was used for dynamic forwards. */
export function createSocksServer (handler: SocksConnectionHandler, options?: SocketOptions): Server {
    return new Server(undefined, { ...options, protocol: 'socks5', socksHandler: handler })
}

export function createConnection (options: SocketConnectOpts & SocketOptions, connectionListener?: () => void): Socket
export function createConnection (port: number, host?: string, connectionListener?: () => void): Socket
export function createConnection (path: string, connectionListener?: () => void): Socket
export function createConnection (...args: any[]): Socket {
    const options = typeof args[0] === 'object' ? args[0] : undefined
    return (new Socket(options) as any).connect(...args)
}

export const connect = createConnection
