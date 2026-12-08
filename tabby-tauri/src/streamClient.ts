/**
 * The one client of the `tabby-stream` protocol (CONTRACTS 2.1), shared by `TauriBackend`'s
 * streams, the `net` shim and the russh shim. Framework-free and tabby-core-free on purpose.
 *
 * - Output arrives on `dataChannel`, events on `eventChannel`. The two channels are not ordered
 *   relative to each other, so every event carries `position` (output bytes sent before it);
 *   an event is held back until that many bytes have arrived.
 * - The id is only known once the opening command resolves, but output may arrive before that:
 *   writes, `end`, acks and a `close` requested early wait for {@link StreamClient.attach}.
 * - Writes and `end` are serialized, so they reach Rust in call order.
 * - Acks are coalesced per microtask.
 */
import { IPCChannel, TauriIPC } from './ipc'

/** Header carrying the stream id for raw-body `stream_write` calls */
export const STREAM_ID_HEADER = 'x-stream-id'

/** `{event, data, position}` from a stream's event channel */
export interface StreamEventMessage {
    event: string
    data?: any // eslint-disable-line @typescript-eslint/no-explicit-any
    /** Output bytes sent before this event; absent from older backends */
    position?: number
}

export interface StreamClientHandlers {
    /** A chunk of output, in order */
    data: (bytes: Uint8Array) => void
    /** An event, after all output that preceded it. `closed` is the last one */
    event: (event: StreamEventMessage) => void
}

export class StreamClosedError extends Error {
    kind = 'closed'
    constructor () {
        super('The stream is closed')
        this.name = 'StreamClosedError'
    }
}

/** Converts what a raw Channel delivers (ArrayBuffer, a view, or a JSON number[]) to bytes */
export function channelBytes (data: unknown): Uint8Array {
    if (data instanceof Uint8Array) {
        return data
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data)
    }
    if (Array.isArray(data)) {
        return Uint8Array.from(data)
    }
    if (typeof data === 'string') {
        return new TextEncoder().encode(data)
    }
    throw new Error(`Unexpected binary payload: ${typeof data}`)
}

export class StreamClient {
    id: number|null = null
    readonly dataChannel: IPCChannel<unknown>
    readonly eventChannel: IPCChannel<StreamEventMessage>

    private received = 0
    private held: StreamEventMessage[] = []
    private closed = false
    private failed = false
    private closeRequested = false
    private pendingAck = 0
    private ackScheduled = false
    private chain: Promise<unknown>
    private resolveId!: () => void

    constructor (private ipc: TauriIPC, private handlers: StreamClientHandlers) {
        this.dataChannel = new ipc.Channel<unknown>(message => this.onData(message))
        this.eventChannel = new ipc.Channel<StreamEventMessage>(message => this.onEvent(message))
        this.chain = new Promise<void>(resolve => {
            this.resolveId = resolve
        })
    }

    /** `closed` was received, or the opening command failed */
    get isClosed (): boolean {
        return this.closed || this.failed
    }

    /** Called with the id the opening command returned */
    attach (id: number): void {
        this.id = id
        this.resolveId()
        if (this.closeRequested) {
            this.close().catch(() => undefined)
        }
        this.flushAck()
    }

    /** The opening command failed: queued writes reject */
    fail (): void {
        this.failed = true
        this.resolveId()
    }

    /** `stream_write`, after every earlier write and `end` */
    write (data: Uint8Array): Promise<void> {
        return this.enqueue(id => this.ipc.invoke('stream_write', data, { headers: { [STREAM_ID_HEADER]: String(id) } }))
    }

    /** `stream_end`: half-closes the write side once queued writes are done */
    end (): Promise<void> {
        return this.enqueue(id => this.ipc.invoke('stream_end', { id }))
    }

    async resize (cols: number, rows: number): Promise<void> {
        if (this.id === null || this.isClosed) {
            return
        }
        await this.ipc.invoke('stream_resize', { id: this.id, cols, rows })
    }

    /** `stream_close`, immediately (queued writes may be dropped); deferred until the id is known */
    async close (): Promise<void> {
        if (this.isClosed) {
            return
        }
        if (this.id === null) {
            this.closeRequested = true
            return
        }
        await this.ipc.invoke('stream_close', { id: this.id })
    }

    async kill (signal?: string): Promise<void> {
        if (this.id === null || this.isClosed) {
            return
        }
        await this.ipc.invoke('stream_kill', { id: this.id, signal: signal ?? null })
    }

    /** `stream_ack`: credit for consumed output */
    ack (bytes: number): void {
        if (bytes <= 0 || this.isClosed) {
            return
        }
        this.pendingAck += bytes
        if (this.ackScheduled) {
            return
        }
        this.ackScheduled = true
        queueMicrotask(() => {
            this.ackScheduled = false
            this.flushAck()
        })
    }

    private enqueue (op: (id: number) => Promise<unknown>): Promise<void> {
        const result = this.chain.then(async () => {
            if (this.id === null || this.isClosed) {
                throw new StreamClosedError()
            }
            await op(this.id)
        })
        // Later operations still run after a failed one; the caller handles the error
        this.chain = result.catch(() => undefined)
        return result
    }

    private flushAck (): void {
        if (this.id === null || this.isClosed || !this.pendingAck) {
            return
        }
        const bytes = this.pendingAck
        this.pendingAck = 0
        this.ipc.invoke('stream_ack', { id: this.id, bytes }).catch(() => undefined)
    }

    private onData (message: unknown): void {
        if (this.closed) {
            return
        }
        const bytes = channelBytes(message)
        if (!bytes.length) {
            return
        }
        this.received += bytes.length
        this.handlers.data(bytes)
        while (this.held.length && (this.held[0].position ?? 0) <= this.received && !this.closed) {
            this.dispatch(this.held.shift()!)
        }
    }

    private onEvent (message: StreamEventMessage): void {
        if (this.closed) {
            return
        }
        // Held back until the output before it arrived; events stay in order behind a held one
        if (this.held.length || (message.position ?? 0) > this.received) {
            this.held.push(message)
            return
        }
        this.dispatch(message)
    }

    private dispatch (message: StreamEventMessage): void {
        if (message.event === 'closed') {
            this.closed = true
            this.held = []
        }
        this.handlers.event(message)
    }
}
