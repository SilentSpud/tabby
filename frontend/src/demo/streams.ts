/**
 * The `tabby-stream` protocol (CONTRACTS 2.1) from the backend's side: output on the `onData`
 * channel, events on `onEvent` with the output position, input through `stream_*` commands.
 */
import { CommandError, header, sendToChannel, type CommandHandler } from './tauri'

const encoder = new TextEncoder()

/** What sits behind a stream: a fake shell, device or socket */
export interface StreamEndpoint {
    input? (data: Uint8Array): void
    resize? (cols: number, rows: number): void
    /** The client half-closed its side */
    end? (): void
    /** The stream went away; stop timers */
    dispose? (): void
}

export interface StreamSink {
    write (data: string|Uint8Array): void
    event (event: string, data?: unknown): void
    exit (code?: number): void
    close (): void
    readonly closed: boolean
}

const streams = new Map<number, DemoStream>()
let nextId = 1

export class DemoStream implements StreamSink {
    readonly id = nextId++
    private _endpoint: StreamEndpoint|null = null
    /** Input that arrived before anything was attached (a shell starts after its channel opens) */
    private pendingInput: Uint8Array[] = []
    private position = 0
    private _closed = false

    get endpoint (): StreamEndpoint {
        return this._endpoint ?? {}
    }

    set endpoint (endpoint: StreamEndpoint) {
        this._endpoint = endpoint
        const pending = this.pendingInput
        this.pendingInput = []
        for (const data of pending) {
            endpoint.input?.(data)
        }
    }

    input (data: Uint8Array): void {
        if (this._endpoint) {
            this._endpoint.input?.(data)
        } else {
            this.pendingInput.push(data)
        }
    }

    constructor (private onData: unknown, private onEvent: unknown) {
        streams.set(this.id, this)
    }

    get closed (): boolean {
        return this._closed
    }

    write (data: string|Uint8Array): void {
        if (this._closed) {
            return
        }
        const bytes = typeof data === 'string' ? encoder.encode(data) : data
        if (!bytes.length) {
            return
        }
        this.position += bytes.length
        sendToChannel(this.onData, bytes)
    }

    event (event: string, data?: unknown): void {
        if (!this._closed) {
            sendToChannel(this.onEvent, { event, data, position: this.position })
        }
    }

    exit (code = 0): void {
        this.event('exit', { code })
        this.close()
    }

    close (): void {
        if (this._closed) {
            return
        }
        this.event('closed')
        this._closed = true
        streams.delete(this.id)
        this.endpoint.dispose?.()
    }
}

/** Opens a stream for a command's `onData`/`onEvent`, connecting `endpoint` once the id is out */
export function openStream (args: { onData: unknown, onEvent: unknown }, connect: (sink: DemoStream) => StreamEndpoint): DemoStream {
    const stream = new DemoStream(args.onData, args.onEvent)
    // After the command resolved, as output from Rust would arrive
    setTimeout(() => {
        if (!stream.closed) {
            stream.endpoint = connect(stream)
        }
    })
    return stream
}

function get (id: number): DemoStream {
    const stream = streams.get(Number(id))
    if (!stream) {
        throw new CommandError('closed', 'The stream is closed')
    }
    return stream
}

function bytesOf (data: unknown): Uint8Array {
    if (data instanceof Uint8Array) {
        return data
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data)
    }
    if (Array.isArray(data)) {
        return Uint8Array.from(data)
    }
    return new Uint8Array(0)
}

export const streamCommands: Record<string, CommandHandler> = {
    stream_write: (args, options) => {
        get(Number(header(options, 'x-stream-id'))).input(bytesOf(args))
    },
    stream_resize: ({ id, cols, rows }) => {
        streams.get(id)?.endpoint.resize?.(cols, rows)
    },
    stream_ack: () => undefined,
    stream_end: ({ id }) => {
        get(id).endpoint.end?.()
    },
    stream_close: ({ id }) => {
        streams.get(id)?.close()
    },
    stream_kill: ({ id }) => {
        const stream = streams.get(id)
        stream?.event('exit', { code: null, signal: 'SIGTERM' })
        stream?.close()
    },
    // Nothing outlives a page load here, so tab recovery starts fresh sessions
    stream_exists: () => false,
    stream_attach: () => {
        throw new CommandError('notFound', 'No such stream')
    },
    stream_hold: () => {
        throw new CommandError('unsupported', 'Streams cannot move between windows in the demo')
    },
}

export { bytesOf }
