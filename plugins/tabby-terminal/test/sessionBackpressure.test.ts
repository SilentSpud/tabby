import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SessionMiddleware, SessionMiddlewareStack } from '../src/api/middleware.ts'
import { AckableStream, BaseSession } from '../src/session.ts'

const logger = { debug () {}, info () {}, warn () {}, error () {}, log () {} } as any

class PressureMiddleware extends SessionMiddleware {
    press (on: boolean): void { this.setBackpressure(on) }
}

class FakeStream implements AckableStream {
    acked: number[] = []
    ack (bytes: number): void { this.acked.push(bytes) }
}

class TestSession extends BaseSession {
    constructor () {
        super(logger)
        this.open = true
    }

    /** What a session does for each output chunk */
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

function sessionWithPressure () {
    const session = new TestSession()
    const pressure = new PressureMiddleware()
    session.middleware.push(pressure)
    const output: number[] = []
    session.middleware.outputToTerminal$.subscribe(data => output.push(...data))
    return { session, pressure, output, stream: new FakeStream() }
}

describe('SessionMiddlewareStack.backpressure$', () => {
    it('is on while any middleware asks for it', () => {
        const stack = new SessionMiddlewareStack()
        const a = new PressureMiddleware()
        const b = new PressureMiddleware()
        stack.push(a)
        stack.push(b)
        const states: boolean[] = []
        stack.backpressure$.subscribe(x => states.push(x))
        a.press(true)
        b.press(true)
        a.press(false)
        b.press(false)
        assert.deepEqual(states, [false, true, false])
    })

    it('drops the pressure of a removed or replaced middleware', () => {
        const stack = new SessionMiddlewareStack()
        const a = new PressureMiddleware()
        stack.push(a)
        const states: boolean[] = []
        stack.backpressure$.subscribe(x => states.push(x))
        a.press(true)
        stack.remove(a)
        const b = new PressureMiddleware()
        stack.push(b)
        b.press(true)
        stack.replace(b, new SessionMiddleware())
        assert.deepEqual(states, [false, true, false, true, false])
    })

    it('ends with no pressure when closed', () => {
        const stack = new SessionMiddlewareStack()
        const a = new PressureMiddleware()
        stack.push(a)
        const states: boolean[] = []
        stack.backpressure$.subscribe({ next: x => states.push(x), complete: () => states.push(null as any) })
        a.press(true)
        stack.close()
        assert.deepEqual(states, [false, true, false, null])
    })
})

describe('BaseSession credit', () => {
    it('acks every chunk without backpressure', () => {
        const { session, stream, output } = sessionWithPressure()
        session.receive(stream, Uint8Array.of(1, 2, 3))
        session.receive(stream, Uint8Array.of(4))
        assert.deepEqual(stream.acked, [3, 1])
        assert.deepEqual(output, [1, 2, 3, 4])
    })

    it('holds credit under backpressure and returns it all when lifted', () => {
        const { session, pressure, stream, output } = sessionWithPressure()
        pressure.press(true)
        session.receive(stream, Uint8Array.of(1, 2, 3))
        session.receive(stream, Uint8Array.of(4, 5))
        // Output still flows; only the credit waits
        assert.deepEqual(output, [1, 2, 3, 4, 5])
        assert.deepEqual(stream.acked, [])
        pressure.press(false)
        assert.deepEqual(stream.acked, [5])
        session.receive(stream, Uint8Array.of(6))
        assert.deepEqual(stream.acked, [5, 1])
    })

    it('keeps the credit of each stream apart', () => {
        const { session, pressure, stream } = sessionWithPressure()
        const next = new FakeStream()
        pressure.press(true)
        session.receive(stream, Uint8Array.of(1, 2))
        session.receive(next, Uint8Array.of(3))
        pressure.press(false)
        assert.deepEqual(stream.acked, [2])
        assert.deepEqual(next.acked, [1])
    })

    it('returns held credit when the session is destroyed', async () => {
        const { session, pressure, stream } = sessionWithPressure()
        pressure.press(true)
        session.receive(stream, Uint8Array.of(1, 2))
        await session.destroy()
        assert.deepEqual(stream.acked, [2])
    })

    it('drops held credit when the session moves to another window', () => {
        const { session, pressure, stream } = sessionWithPressure()
        pressure.press(true)
        session.receive(stream, Uint8Array.of(1, 2))
        session.release()
        assert.deepEqual(stream.acked, [])
    })
})
