// SSH channel and agent streams over the shared `tabby-stream` client (CONTRACTS 2.1):
// output on an `onData` channel, events on an `onEvent` channel, input via `stream_*`.
//
// SSH streams run without credit-based flow control on the Rust side (russh adjusts the SSH
// window as soon as data arrives, so a slow consumer must not stall the connection), so
// nothing is acknowledged here.
import { getIPC } from '../ipc'
import { StreamClient, StreamEventMessage } from '../streamClient'
import { toError } from './backend'
import { base64Decode } from './encoding'

export type StreamEvent =
    | { event: 'exit', data: { code?: number | null, signal?: string | null, coreDumped?: boolean | null, errorMessage?: string | null } }
    | { event: 'error', data: { message: string } }
    | { event: 'end' }
    | { event: 'extendedData', data: { ext: number, data: string } }
    | { event: 'closed' }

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

export class StreamReceiver {
    private client: StreamClient

    constructor (private handlers: StreamHandlers) {
        this.client = new StreamClient(getIPC(), {
            data: data => this.handlers.data(data),
            event: message => this.dispatch(message as StreamEvent & StreamEventMessage),
        })
    }

    /** Stream id, known once the opening command resolves. */
    get id (): number | null {
        return this.client.id
    }

    get onData (): unknown {
        return this.client.dataChannel
    }

    get onEvent (): unknown {
        return this.client.eventChannel
    }

    /** Called with the id returned by the command the channels were passed to. */
    attach (id: number): void {
        this.client.attach(id)
    }

    private dispatch (e: StreamEvent): void {
        switch (e.event) {
            case 'extendedData':
                this.handlers.extendedData(e.data.ext, base64Decode(e.data.data))
                break
            case 'end':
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
                this.handlers.closed()
                break
        }
    }

    private requireOpen (): void {
        if (this.client.id === null) {
            throw new Error('Stream is not open yet')
        }
    }

    async write (data: Uint8Array): Promise<void> {
        this.requireOpen()
        await this.client.write(data).catch(e => {
            throw toError(e)
        })
    }

    async eof (): Promise<void> {
        this.requireOpen()
        await this.client.end().catch(e => {
            throw toError(e)
        })
    }

    async resize (cols: number, rows: number): Promise<void> {
        this.requireOpen()
        await this.client.resize(cols, rows).catch(e => {
            throw toError(e)
        })
    }

    async close (): Promise<void> {
        this.requireOpen()
        await this.client.close().catch(e => {
            throw toError(e)
        })
    }

    /** Extra: see `StreamClient.hold` (a tab moving to another window). */
    async hold (): Promise<void> {
        await this.client.hold().catch(e => {
            throw toError(e)
        })
    }

    /** Extra. */
    async resume (): Promise<void> {
        await this.client.resume().catch(e => {
            throw toError(e)
        })
    }

    /** Extra. */
    release (): void {
        this.client.release()
    }
}
