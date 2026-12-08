import { Socket, Server, createServer } from 'net'
import { AsyncSubject, Observable, Subject } from 'rxjs'
import {
    BackendError, BackendNotSupportedError, BackendStream, PendingTcpConnection, SerialOpenOptions, SerialPortInfo, StreamEvent,
    TcpConnectOptions, TcpConnection, TcpListenOptions, TcpListener, asPlainBytes, toBytes,
} from 'tabby-core'

let nextStreamId = 1_000_000

/**
 * Wraps a Node duplex (socket, serial port) as a `BackendStream`. Output and events are buffered
 * until their first subscriber, like the Tauri implementation.
 */
export class NodeDuplexStream implements BackendStream {
    readonly id = nextStreamId++
    readonly output$: Observable<Uint8Array>
    readonly events$: Observable<StreamEvent>
    readonly closed$: Observable<void>

    private output = new Subject<Uint8Array>()
    private events = new Subject<StreamEvent>()
    private closed = new AsyncSubject<void>()
    private pendingOutput: Uint8Array[]|null = []
    private pendingEvents: StreamEvent[]|null = []
    private isClosed = false

    constructor (protected duplex: {
        on: (event: string, handler: (...args: any[]) => void) => any
        write: (data: Uint8Array) => any
        destroy?: () => any
        close?: () => any
    }) {
        this.output$ = new Observable<Uint8Array>(subscriber => {
            const subscription = this.output.subscribe(subscriber)
            const pending = this.pendingOutput
            this.pendingOutput = null
            for (const chunk of pending ?? []) {
                subscriber.next(chunk)
            }
            if (this.isClosed && pending) {
                subscriber.complete()
            }
            return subscription
        })
        this.events$ = new Observable<StreamEvent>(subscriber => {
            const subscription = this.events.subscribe(subscriber)
            const pending = this.pendingEvents
            this.pendingEvents = null
            for (const event of pending ?? []) {
                subscriber.next(event)
            }
            if (this.isClosed && pending) {
                subscriber.complete()
            }
            return subscription
        })
        this.closed$ = this.closed.asObservable()

        duplex.on('data', (data: Uint8Array) => {
            const bytes = asPlainBytes(toBytes(data))
            if (this.pendingOutput) {
                this.pendingOutput.push(bytes)
            } else {
                this.output.next(bytes)
            }
        })
        duplex.on('error', (error: Error) => this.emitEvent({ event: 'error', data: { message: error.message } }))
        duplex.on('close', () => this.markClosed())
    }

    async write (data: Uint8Array): Promise<void> {
        if (!this.isClosed) {
            this.duplex.write(data)
        }
    }

    async resize (): Promise<void> { }

    // Node streams apply their own backpressure
    ack (): void { }

    async close (): Promise<void> {
        if (this.duplex.close) {
            this.duplex.close()
        } else {
            this.duplex.destroy?.()
        }
    }

    async kill (): Promise<void> {
        await this.close()
    }

    private emitEvent (event: StreamEvent) {
        if (this.pendingEvents) {
            this.pendingEvents.push(event)
        } else {
            this.events.next(event)
        }
    }

    private markClosed () {
        if (this.isClosed) {
            return
        }
        this.emitEvent({ event: 'closed' })
        this.isClosed = true
        if (!this.pendingOutput) {
            this.output.complete()
        }
        if (!this.pendingEvents) {
            this.events.complete()
        }
        this.closed.next()
        this.closed.complete()
    }
}

class SocketStream extends NodeDuplexStream implements TcpConnection {
    readonly remoteAddress?: string
    readonly remotePort?: number

    constructor (socket: Socket) {
        super(socket)
        this.remoteAddress = socket.remoteAddress
        this.remotePort = socket.remotePort
    }
}

export function connectTcp (options: TcpConnectOptions): Promise<TcpConnection> {
    return new Promise((resolve, reject) => {
        const socket = new Socket()
        const onError = (error: Error) => reject(new BackendError('io', error.message))
        socket.once('error', onError)
        const onConnect = () => {
            socket.off('error', onError)
            resolve(new SocketStream(socket))
        }
        if ('path' in options) {
            socket.connect({ path: options.path }, onConnect)
        } else {
            socket.connect(options.port, options.host, onConnect)
        }
    })
}

class NodeTcpListener implements TcpListener {
    readonly listenerId: number
    readonly connection$: Observable<PendingTcpConnection>
    readonly error$: Observable<string>
    private connections = new Subject<PendingTcpConnection>()
    private errors = new Subject<string>()
    private nextPendingId = 1

    constructor (private server: Server, readonly host: string, readonly port: number) {
        this.listenerId = nextStreamId++
        this.connection$ = this.connections.asObservable()
        this.error$ = this.errors.asObservable()
        server.on('connection', (socket: Socket) => {
            socket.pause()
            const pendingId = this.nextPendingId++
            this.connections.next({
                pendingId,
                remoteAddress: socket.remoteAddress ?? '',
                remotePort: socket.remotePort ?? 0,
                async accept () {
                    const stream = new SocketStream(socket)
                    socket.resume()
                    return stream
                },
                async reject () {
                    socket.destroy()
                },
            })
        })
        server.on('error', error => this.errors.next(error.message))
        server.on('close', () => {
            this.connections.complete()
            this.errors.complete()
        })
    }

    async close (): Promise<void> {
        await new Promise<void>(resolve => this.server.close(() => resolve()))
    }
}

export function listenTcp (options: TcpListenOptions): Promise<TcpListener> {
    if (options.protocol === 'socks5') {
        return Promise.reject(new BackendNotSupportedError('A SOCKS5 listener'))
    }
    return new Promise((resolve, reject) => {
        const server = createServer()
        server.once('error', error => reject(new BackendError('io', error.message)))
        server.listen(options.port, options.host, () => {
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : options.port
            resolve(new NodeTcpListener(server, options.host, port))
        })
    })
}

function serialBinding (): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('@serialport/bindings-cpp').autoDetect()
}

export async function listSerialPorts (): Promise<SerialPortInfo[]> {
    const ports = await serialBinding().list()
    return ports.map(x => ({
        path: x.path,
        manufacturer: x.manufacturer ?? null,
        serialNumber: x.serialNumber ?? null,
        vendorId: x.vendorId ?? null,
        productId: x.productId ?? null,
    }))
}

export async function openSerial (options: SerialOpenOptions): Promise<BackendStream> {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { SerialPortStream } = require('@serialport/stream')
    const serial = new SerialPortStream({
        binding: serialBinding(),
        path: options.path,
        autoOpen: false,
        baudRate: options.baudRate,
        dataBits: options.dataBits,
        stopBits: options.stopBits,
        parity: options.parity,
        rtscts: options.rtscts,
        xon: options.xon,
        xoff: options.xoff,
        xany: options.xany,
    })
    await new Promise<void>((resolve, reject) => {
        serial.open((error?: Error|null) => error ? reject(new BackendError('io', error.message)) : resolve())
    })
    return new NodeDuplexStream(serial)
}
