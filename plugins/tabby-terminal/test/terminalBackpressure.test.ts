import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FlowControl, OutputBacklog } from '../src/frontends/flowControl.ts'
import { AckableStream, BaseSession } from '../src/session.ts'

const logger = { debug () {}, info () {}, warn () {}, error () {}, log () {} } as any

/** An xterm that parses only when told to */
class SlowXterm {
    queue: { length: number, callback?: () => void }[] = []
    parsed = 0

    write (data: string, callback?: () => void): void {
        this.queue.push({ length: data.length, callback })
    }

    /** Parses everything written so far */
    parse (): void {
        while (this.queue.length) {
            const { length, callback } = this.queue.shift()!
            this.parsed += length
            callback?.()
        }
    }

    get unparsed (): number {
        return this.queue.reduce((sum, x) => sum + x.length, 0)
    }
}

class FakeStream implements AckableStream {
    acked = 0
    ack (bytes: number): void { this.acked += bytes }
}

class TestSession extends BaseSession {
    constructor () {
        super(logger)
        this.open = true
        this.releaseInitialDataBuffer()
    }

    receive (stream: AckableStream, data: Uint8Array): void {
        this.emitOutput(data)
        this.ackOutput(stream, data.length)
    }

    async start (): Promise<void> { }
    resize (): void { }
    write (): void { }
    kill (): void { }
    async gracefullyKillProcess (): Promise<void> { }
    supportsWorkingDirectory (): boolean { return false }
    async getWorkingDirectory (): Promise<string|null> { return null }
}

function deferred () {
    let resolve!: () => void
    let reject!: (e: Error) => void
    const promise = new Promise<void>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

/**
 * A session wired to a slow xterm the way BaseTerminalTabComponent does it: output goes
 * through one write chain into FlowControl and is counted by an OutputBacklog
 */
function terminal () {
    const xterm = new SlowXterm()
    const flow = new FlowControl(() => xterm as any, 1000, 250)
    const session = new TestSession()
    const backlog = new OutputBacklog(on => session.setTerminalBackpressure(on), 1000, 250)
    let lock = Promise.resolve()
    session.output$.subscribe(data => {
        lock = lock.then(() => flow.write(data))
        backlog.track(data.length, lock)
    })
    return { xterm, flow, session, backlog, stream: new FakeStream() }
}

/** A producer that stops when the backend would: 2000 bytes sent without credit */
function produce (t: ReturnType<typeof terminal>, total: { sent: number }): void {
    const chunk = new Uint8Array(100).fill(0x61)
    while (total.sent - t.stream.acked < 2000) {
        t.session.receive(t.stream, chunk)
        total.sent += chunk.length
    }
}

describe('FlowControl', () => {
    it('holds writes back while xterm is behind and lets them go once it caught up', async () => {
        const xterm = new SlowXterm()
        const flow = new FlowControl(() => xterm as any, 1000, 250)
        await flow.write('a'.repeat(600))
        await flow.write('a'.repeat(600))
        let third = false
        const write = flow.write('a'.repeat(100)).then(() => third = true)
        await tick()
        assert.equal(third, false)
        assert.equal(xterm.unparsed, 1200)
        xterm.parse()
        await write
        assert.equal(xterm.unparsed, 100)
    })

    it('drains once everything was parsed', async () => {
        const xterm = new SlowXterm()
        const flow = new FlowControl(() => xterm as any, 1000, 250)
        await flow.write('a'.repeat(1500))
        let drained = false
        const drain = flow.drain().then(() => drained = true)
        await tick()
        assert.equal(drained, false)
        xterm.parse()
        await tick()
        xterm.parse()
        await drain
    })
})

describe('OutputBacklog', () => {
    it('holds above the high watermark until the backlog drops to the low one', async () => {
        const states: boolean[] = []
        const backlog = new OutputBacklog(on => states.push(on), 1000, 250)
        const writes = [0, 1, 2].map(() => deferred())
        backlog.track(600, writes[0].promise)
        backlog.track(600, writes[1].promise)
        assert.deepEqual(states, [true])
        backlog.track(100, writes[2].promise)
        writes[0].resolve()
        await tick()
        assert.deepEqual(states, [true])
        writes[1].resolve()
        await tick()
        assert.deepEqual(states, [true, false])
        writes[2].reject(new Error('Frontend not ready'))
        await tick()
        assert.equal(backlog.pending, 0)
    })

    it('lets go when disposed and never holds again', async () => {
        const states: boolean[] = []
        const backlog = new OutputBacklog(on => states.push(on), 1000, 250)
        const stuck = new Promise<void>(() => null)
        backlog.track(2000, stuck)
        backlog.dispose()
        backlog.track(2000, stuck)
        assert.deepEqual(states, [true, false])
    })
})

describe('Terminal backpressure', () => {
    it('pauses a fast producer while xterm is behind and resumes it after', async () => {
        const t = terminal()
        const total = { sent: 0 }
        produce(t, total)
        await tick()
        // The backend ran out of credit: more output can't arrive until xterm parses
        const paused = total.sent
        produce(t, total)
        assert.equal(total.sent, paused)
        assert.ok(t.xterm.unparsed <= 1100, `xterm holds ${t.xterm.unparsed} unparsed`)
        assert.ok(t.backlog.pending <= 2000)

        for (let round = 0; round < 20 && t.stream.acked < paused; round++) {
            t.xterm.parse()
            await tick()
        }
        assert.equal(t.stream.acked, paused)
        produce(t, total)
        assert.ok(total.sent > paused, 'the producer resumes')
    })

    it('keeps memory bounded over a long run', async () => {
        const t = terminal()
        const total = { sent: 0 }
        let maxBuffered = 0
        while (total.sent < 100_000) {
            produce(t, total)
            await tick()
            maxBuffered = Math.max(maxBuffered, t.backlog.pending + t.xterm.unparsed)
            t.xterm.parse()
            await tick()
        }
        for (let round = 0; round < 50 && t.xterm.parsed < total.sent; round++) {
            t.xterm.parse()
            await tick()
        }
        // The backlog's high watermark, the backend's credit and xterm's high watermark plus a chunk
        assert.ok(maxBuffered <= 1000 + 2000 + 1100, `buffered up to ${maxBuffered}`)
        assert.equal(t.xterm.parsed, total.sent)
    })

    it('never pauses when the terminal takes output at once (an unloaded tab)', async () => {
        const session = new TestSession()
        const backlog = new OutputBacklog(on => session.setTerminalBackpressure(on), 1000, 250)
        session.output$.subscribe(data => backlog.track(data.length, Promise.resolve()))
        const stream = new FakeStream()
        for (let i = 0; i < 100; i++) {
            session.receive(stream, new Uint8Array(100))
            await tick()
        }
        assert.equal(stream.acked, 100 * 100)
    })

    it('returns held credit when the session is destroyed', async () => {
        const t = terminal()
        const total = { sent: 0 }
        produce(t, total)
        await tick()
        assert.ok(t.stream.acked < total.sent)
        await t.session.destroy()
        assert.equal(t.stream.acked, total.sent)
    })
})
