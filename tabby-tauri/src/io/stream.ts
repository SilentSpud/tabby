import { ChannelLike, command, toError, transport, wrapBytes } from './transport'

const STREAM_PLUGIN = 'tabby-io-stream'

/** `{ event, data }` from a stream's `onEvent` channel (CONTRACTS.md §2.1). */
export interface StreamEventMessage {
    event: 'exit' | 'error' | 'end' | 'closed' | string
    data?: { message?: string, bytes?: number, code?: number, signal?: string }
}

export interface StreamCallbacks {
    data: (bytes: Uint8Array) => void
    end: () => void
    error: (error: Error) => void
    closed: () => void
}

/**
 * Client side of one Rust stream: owns its two channels, orders `end`/`closed` after the data
 * they follow (the two channels aren't ordered relative to each other; the events carry the
 * byte total), serializes writes, and batches acknowledgements.
 *
 * The id is only known once the opening command resolves, but output may arrive before that;
 * writes and acks wait for {@link attach}.
 */
export class StreamHandle {
    id: number | null = null
    readonly dataChannel: ChannelLike<ArrayBuffer | number[]>
    readonly eventChannel: ChannelLike<StreamEventMessage>

    private received = 0
    private deferred: { message: StreamEventMessage, bytes: number }[] = []
    private pendingAck = 0
    private ackScheduled = false
    private writeChain: Promise<void>
    private resolveId!: (id: number | null) => void
    private closed = false
    private closeRequested = false

    constructor (private callbacks: StreamCallbacks) {
        const t = transport()
        this.dataChannel = t.channel<ArrayBuffer | number[]>(data => this.onData(data))
        this.eventChannel = t.channel<StreamEventMessage>(message => this.onEvent(message))
        this.writeChain = new Promise<number | null>(resolve => {
            this.resolveId = resolve
        }).then(() => undefined)
    }

    /** Called with the id from the opening command. */
    attach (id: number): void {
        this.id = id
        this.resolveId(id)
        if (this.closeRequested) {
            this.close()
            return
        }
        this.flushAck()
    }

    /** The opening command failed: fail pending writes. */
    fail (): void {
        this.closed = true
        this.resolveId(null)
    }

    get isClosed (): boolean {
        return this.closed
    }

    write (data: Uint8Array): Promise<void> {
        const result = this.writeChain.then(async () => {
            if (this.id === null || this.closed) {
                throw new Error('This socket has been ended by the other party')
            }
            await transport().invoke(command(STREAM_PLUGIN, 'stream_write'), data, { 'x-stream-id': String(this.id) })
        })
        // Later writes still run after a failed one; the caller handles the error.
        this.writeChain = result.catch(() => undefined)
        return result.catch(e => {
            throw toError(e)
        })
    }

    /** Half-closes the write side once all queued writes are done. */
    end (): Promise<void> {
        const result = this.writeChain.then(async () => {
            if (this.id === null || this.closed) {
                return
            }
            await transport().invoke(command(STREAM_PLUGIN, 'stream_end'), { id: this.id })
        })
        this.writeChain = result.catch(() => undefined)
        return result.catch(e => {
            throw toError(e)
        })
    }

    /** Closes immediately, dropping queued writes. */
    close (): void {
        if (this.id === null) {
            this.closeRequested = true
            return
        }
        if (this.closed) {
            return
        }
        transport().invoke(command(STREAM_PLUGIN, 'stream_close'), { id: this.id }).catch(() => undefined)
    }

    resize (cols: number, rows: number): Promise<void> {
        if (this.id === null) {
            return Promise.resolve()
        }
        return transport().invoke<undefined>(command(STREAM_PLUGIN, 'stream_resize'), { id: this.id, cols, rows })
    }

    /** Acknowledges consumed output (credit-based backpressure). */
    ack (bytes: number): void {
        this.pendingAck += bytes
        if (!this.ackScheduled) {
            this.ackScheduled = true
            queueMicrotask(() => {
                this.ackScheduled = false
                this.flushAck()
            })
        }
    }

    private flushAck (): void {
        if (this.id === null || this.closed || !this.pendingAck) {
            return
        }
        const bytes = this.pendingAck
        this.pendingAck = 0
        transport().invoke(command(STREAM_PLUGIN, 'stream_ack'), { id: this.id, bytes }).catch(() => undefined)
    }

    private onData (data: ArrayBuffer | number[]): void {
        const bytes = wrapBytes(data)
        this.received += bytes.byteLength
        this.callbacks.data(bytes)
        while (this.deferred.length && this.deferred[0].bytes <= this.received) {
            this.dispatch(this.deferred.shift()!.message)
        }
    }

    private onEvent (message: StreamEventMessage): void {
        const bytes = message.data?.bytes
        if ((message.event === 'end' || message.event === 'closed') && typeof bytes === 'number' && bytes > this.received) {
            this.deferred.push({ message, bytes })
            return
        }
        if (this.deferred.length && (message.event === 'end' || message.event === 'closed')) {
            this.deferred.push({ message, bytes: this.received })
            return
        }
        this.dispatch(message)
    }

    private dispatch (message: StreamEventMessage): void {
        switch (message.event) {
            case 'end':
                this.callbacks.end()
                break
            case 'error':
                this.callbacks.error(new Error(message.data?.message ?? 'Stream error'))
                break
            case 'closed':
                this.closed = true
                this.callbacks.closed()
                break
        }
    }
}
