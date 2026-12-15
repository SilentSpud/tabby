/**
 * `openWebSocket` over `ws_connect` (crates/tabby-ws): the connection is a byte stream framed as
 * `[kind: u8][length: u32 BE][payload]` both ways, so message boundaries and kinds survive.
 */
import { AsyncSubject, Observable, Subject } from 'rxjs'
import { BackendStream, WebSocketClose, WebSocketConnection, bytesToString, concatBytes, stringToBytes } from 'tabby-core'

export const FRAME_BINARY = 0
export const FRAME_TEXT = 1
export const FRAME_CLOSE = 2
export const FRAME_ERROR = 3

export function encodeFrame (kind: number, payload: Uint8Array): Uint8Array {
    const frame = new Uint8Array(5 + payload.length)
    frame[0] = kind
    new DataView(frame.buffer).setUint32(1, payload.length)
    frame.set(payload, 5)
    return frame
}

/** Splits a byte stream into frames; chunks may cut a frame anywhere */
export class FrameDecoder {
    private chunks: Uint8Array[] = []
    private buffered = 0
    /** Bytes the next frame needs; chunks are joined only once they're all here */
    private needed = 5

    push (chunk: Uint8Array): { kind: number, payload: Uint8Array }[] {
        if (chunk.length) {
            this.chunks.push(chunk)
            this.buffered += chunk.length
        }
        if (this.buffered < this.needed) {
            return []
        }
        let buffer = this.chunks.length === 1 ? this.chunks[0] : concatBytes(this.chunks)
        const frames: { kind: number, payload: Uint8Array }[] = []
        this.needed = 5
        while (buffer.length >= 5) {
            const length = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength).getUint32(1)
            if (buffer.length < 5 + length) {
                this.needed = 5 + length
                break
            }
            frames.push({ kind: buffer[0], payload: buffer.subarray(5, 5 + length) })
            buffer = buffer.subarray(5 + length)
        }
        this.chunks = buffer.length ? [buffer] : []
        this.buffered = buffer.length
        return frames
    }
}

export function decodeClose (payload: Uint8Array): WebSocketClose {
    if (payload.length < 2) {
        return {}
    }
    return { code: (payload[0] << 8) | payload[1], reason: bytesToString(payload.subarray(2)) }
}

export class TauriWebSocketConnection implements WebSocketConnection {
    readonly message$: Observable<string|Uint8Array>
    readonly closed$: Observable<WebSocketClose>
    private messages = new Subject<string|Uint8Array>()
    private closed = new AsyncSubject<WebSocketClose>()
    private decoder = new FrameDecoder()
    private ended: WebSocketClose|null = null

    constructor (private stream: BackendStream, readonly protocol: string) {
        this.message$ = this.messages.asObservable()
        this.closed$ = this.closed.asObservable()
        stream.output$.subscribe(chunk => {
            for (const frame of this.decoder.push(chunk)) {
                this.onFrame(frame.kind, frame.payload)
            }
            stream.ack(chunk.length)
        })
        stream.events$.subscribe(event => {
            if (event.event === 'error') {
                this.ended ??= { error: String(event.data?.message ?? 'Connection error') }
            } else if (event.event === 'end') {
                stream.close().catch(() => null)
            }
        })
        stream.closed$.subscribe(() => this.finish())
    }

    async send (data: string|Uint8Array): Promise<void> {
        const frame = typeof data === 'string'
            ? encodeFrame(FRAME_TEXT, stringToBytes(data))
            : encodeFrame(FRAME_BINARY, data)
        await this.stream.write(frame)
    }

    async close (code?: number, reason?: string): Promise<void> {
        if (code === undefined) {
            await this.stream.close()
            return
        }
        const payload = concatBytes([Uint8Array.of(code >> 8, code & 0xff), stringToBytes(reason ?? '')])
        await this.stream.write(encodeFrame(FRAME_CLOSE, payload))
    }

    private onFrame (kind: number, payload: Uint8Array) {
        if (kind === FRAME_BINARY) {
            this.messages.next(payload)
        } else if (kind === FRAME_TEXT) {
            this.messages.next(bytesToString(payload))
        } else if (kind === FRAME_CLOSE) {
            this.ended ??= decodeClose(payload)
        } else if (kind === FRAME_ERROR) {
            this.ended ??= { error: bytesToString(payload) }
        }
    }

    private finish () {
        this.messages.complete()
        this.closed.next(this.ended ?? {})
        this.closed.complete()
    }
}
