// Client side of a plugin byte stream (CONTRACTS 2.1): output on an `onData` channel, events
// on an `onEvent` channel, input via `ssh_stream_*` commands.
//
// The two IPC channels have no ordering between them, so every event carries `position`,
// the number of output bytes sent before it; events are held back until that many bytes
// have arrived. Output is acknowledged (`ssh_stream_ack`) as it is handed on, which is
// what keeps the Rust side under its unacked-bytes limit.
//
// When the rust-core `tabby-stream` crate lands, the `ssh_stream_*` commands become its
// `stream_*` commands; only the command names here change.
import { call, channel, STREAM_ID_HEADER, toBytes } from './backend'
import { base64Decode } from './encoding'

export type StreamEvent =
    | { event: 'exit', data: { code?: number | null, signal?: string | null, coreDumped?: boolean | null, errorMessage?: string | null } }
    | { event: 'error', data: { message: string } }
    | { event: 'eof' }
    | { event: 'extendedData', data: { ext: number, data: string } }
    | { event: 'closed' }

export type StreamEventEnvelope = StreamEvent & { position: number }

export interface ExitStatus {
    code?: number
    signal?: string
    coreDumped?: boolean
    errorMessage?: string
}

export interface StreamHandlers {
    data: (data: Uint8Array) => void
    extendedData: (ext: number, data: Uint8Array) => void
    eof: () => void
    exit: (status: ExitStatus) => void
    error: (message: string) => void
    closed: () => void
}

/** Bytes acknowledged per `ssh_stream_ack` call at most (more are batched per tick). */
const ACK_BATCH = 256 * 1024

export class StreamReceiver {
    /** Stream id, known once the opening command resolves. */
    id: number | null = null
    readonly onData: unknown
    readonly onEvent: unknown
    private received = 0
    private pending: StreamEventEnvelope[] = []
    private unacked = 0
    private ackScheduled = false
    private closed = false

    constructor (private handlers: StreamHandlers) {
        this.onData = channel<ArrayBuffer | number[]>(data => this.handleData(toBytes(data)))
        this.onEvent = channel<StreamEventEnvelope>(envelope => this.handleEvent(envelope))
    }

    /** Called with the id returned by the command the channels were passed to. */
    attach (id: number): void {
        this.id = id
        if (this.unacked) {
            this.scheduleAck()
        }
    }

    private handleData (data: Uint8Array): void {
        if (this.closed || !data.length) {
            return
        }
        this.received += data.length
        this.unacked += data.length
        this.handlers.data(data)
        this.flushEvents()
        if (this.unacked >= ACK_BATCH) {
            this.ack()
        } else {
            this.scheduleAck()
        }
    }

    private handleEvent (envelope: StreamEventEnvelope): void {
        if (this.closed) {
            return
        }
        this.pending.push(envelope)
        this.flushEvents()
    }

    private flushEvents (): void {
        while (this.pending.length && this.pending[0].position <= this.received && !this.closed) {
            this.dispatch(this.pending.shift()!)
        }
    }

    private dispatch (e: StreamEventEnvelope): void {
        switch (e.event) {
            case 'extendedData':
                this.handlers.extendedData(e.data.ext, base64Decode(e.data.data))
                break
            case 'eof':
                this.handlers.eof()
                break
            case 'exit':
                this.handlers.exit({
                    code: e.data.code ?? undefined,
                    signal: e.data.signal ?? undefined,
                    coreDumped: e.data.coreDumped ?? undefined,
                    errorMessage: e.data.errorMessage ?? undefined,
                })
                break
            case 'error':
                this.handlers.error(e.data.message)
                break
            case 'closed':
                this.closed = true
                this.pending = []
                this.handlers.closed()
                break
        }
    }

    private scheduleAck (): void {
        if (this.ackScheduled) {
            return
        }
        this.ackScheduled = true
        queueMicrotask(() => {
            this.ackScheduled = false
            this.ack()
        })
    }

    private ack (): void {
        if (this.id === null || !this.unacked || this.closed) {
            return
        }
        const bytes = this.unacked
        this.unacked = 0
        call('ssh_stream_ack', { id: this.id, bytes }).catch(() => null)
    }

    private requireId (): number {
        if (this.id === null) {
            throw new Error('Stream is not open yet')
        }
        return this.id
    }

    async write (data: Uint8Array): Promise<void> {
        await call('ssh_stream_write', data, { headers: { [STREAM_ID_HEADER]: String(this.requireId()) } })
    }

    async eof (): Promise<void> {
        await call('ssh_stream_eof', { id: this.requireId() })
    }

    async resize (cols: number, rows: number): Promise<void> {
        await call('ssh_stream_resize', { id: this.requireId(), cols, rows })
    }

    async close (): Promise<void> {
        await call('ssh_stream_close', { id: this.requireId() })
    }
}
