import { describe, expect, it } from 'vitest'
import { AsyncSubject, Subject } from 'rxjs'
import { encodeFrame, FRAME_BINARY, FRAME_CLOSE, FRAME_ERROR, FRAME_TEXT, FrameDecoder, TauriWebSocketConnection } from './webSocket'

class FakeStream {
    id = 1
    output$ = new Subject<Uint8Array>()
    events$ = new Subject<any>()
    closed$ = new AsyncSubject<void>()
    written: Uint8Array[] = []
    acked = 0
    closeCalls = 0
    async write (data: Uint8Array) { this.written.push(data) }
    async resize () { }
    ack (n: number) { this.acked += n }
    async close () { this.closeCalls++ }
    async kill () { }
    finish () { this.closed$.next(); this.closed$.complete() }
}

const bytes = (s: string) => new TextEncoder().encode(s)

function concatFrames (...frames: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(frames.reduce((n, f) => n + f.length, 0))
    let offset = 0
    for (const f of frames) {
        out.set(f, offset)
        offset += f.length
    }
    return out
}

describe('ws_connect framing', () => {
    it('reassembles frames split anywhere', () => {
        const decoder = new FrameDecoder()
        // TextEncoder's arrays come from another realm under jsdom
        const push = (chunk: Uint8Array) => decoder.push(chunk).map(f => ({ kind: f.kind, payload: [...f.payload] }))
        const stream = new Uint8Array([...encodeFrame(FRAME_TEXT, bytes('hi')), ...encodeFrame(FRAME_BINARY, Uint8Array.of(9))])
        expect(push(stream.subarray(0, 3))).toEqual([])
        expect(push(stream.subarray(3, 8))).toEqual([{ kind: FRAME_TEXT, payload: [...bytes('hi')] }])
        expect(push(stream.subarray(8))).toEqual([{ kind: FRAME_BINARY, payload: [9] }])
    })

    it('reassembles a large frame from many chunks', () => {
        const decoder = new FrameDecoder()
        const payload = new Uint8Array(16 * 1024 * 1024).map((_, i) => i * 7)
        const frames = concatFrames(encodeFrame(FRAME_BINARY, payload), encodeFrame(FRAME_TEXT, bytes('x')))
        const out: { kind: number, payload: Uint8Array }[] = []
        // The header split across chunks too
        out.push(...decoder.push(frames.subarray(0, 3)))
        for (let i = 3; i < frames.length; i += 64 * 1024) {
            out.push(...decoder.push(frames.subarray(i, Math.min(i + 64 * 1024, frames.length))))
        }
        expect(out.map(f => [f.kind, f.payload.length])).toEqual([[FRAME_BINARY, payload.length], [FRAME_TEXT, 1]])
        expect(out[0].payload.every((b, i) => b === payload[i])).toBe(true)
    })

    it('delivers messages, acks and reports the close frame', async () => {
        const stream = new FakeStream()
        const connection = new TauriWebSocketConnection(stream as any, 'tty')
        const messages: unknown[] = []
        const closes: unknown[] = []
        connection.message$.subscribe(m => messages.push(m))
        connection.closed$.subscribe(c => closes.push(c))
        const chunk = new Uint8Array([
            ...encodeFrame(FRAME_TEXT, bytes('a')),
            ...encodeFrame(FRAME_BINARY, Uint8Array.of(1)),
            ...encodeFrame(FRAME_CLOSE, Uint8Array.from([0x0f, 0xa1, ...bytes('bye')])),
        ])
        stream.output$.next(chunk)
        expect(messages).toEqual(['a', Uint8Array.of(1)])
        expect(stream.acked).toBe(chunk.length)
        stream.events$.next({ event: 'end' })
        expect(stream.closeCalls).toBe(1)
        stream.finish()
        expect(closes).toEqual([{ code: 4001, reason: 'bye' }])
    })

    it('reports errors and frames what it sends', async () => {
        const stream = new FakeStream()
        const connection = new TauriWebSocketConnection(stream as any, '')
        const closes: unknown[] = []
        connection.closed$.subscribe(c => closes.push(c))
        await connection.send('x')
        await connection.send(Uint8Array.of(7))
        await connection.close(1000, '')
        expect(stream.written).toEqual([encodeFrame(FRAME_TEXT, bytes('x')), encodeFrame(FRAME_BINARY, Uint8Array.of(7)), encodeFrame(FRAME_CLOSE, Uint8Array.of(0x03, 0xe8))])
        stream.output$.next(encodeFrame(FRAME_ERROR, bytes('reset')))
        stream.finish()
        expect(closes).toEqual([{ error: 'reset' }])
    })
})
