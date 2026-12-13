import { describe, expect, it } from 'vitest'
import { Subject } from 'rxjs'
import { Backend, HostAppService, Injector, LogService, Platform } from 'tabby-core'
import { TelnetSession, type TelnetProfile } from './session'

const IAC = 0xff
const logger = { debug () {}, info () {}, warn () {}, error () {}, log () {} }

class FakeSocket {
    output$ = new Subject<Uint8Array>()
    events$ = new Subject<any>()
    written: number[] = []
    async write (data: Uint8Array) { this.written.push(...data) }
    ack () { }
    async close () { }
}

async function connect () {
    const sockets: FakeSocket[] = []
    const injector = Injector.create([
        { provide: LogService, useValue: { create: () => logger } },
        { provide: HostAppService, useValue: { platform: Platform.Linux } },
        { provide: Backend, useValue: { streams: { openTcp: async () => {
            const socket = new FakeSocket()
            sockets.push(socket)
            return socket
        } } } },
    ])
    const profile = { type: 'telnet', name: 'x', options: { host: 'h', port: 23, input: {}, scripts: [] } } as unknown as TelnetProfile
    const session = new TelnetSession(injector, profile)
    const output: number[] = []
    session.middleware.outputToTerminal$.subscribe(data => output.push(...data))
    await session.start()
    return { session, socket: () => sockets.at(-1)!, output }
}

describe('telnet protocol detection', () => {
    it('negotiates when the connection starts with IAC', async () => {
        const { socket } = await connect()
        socket().output$.next(Uint8Array.of(IAC, 251, 1))
        expect(socket().written[0]).toBe(IAC)
    })

    it('passes a later chunk that starts with 0xFF through untouched on a raw connection', async () => {
        const { socket, output } = await connect()
        socket().output$.next(Uint8Array.from([0x24, 0x20]))
        // e.g. a ZMODEM data subpacket split right before a 0xFF byte
        socket().output$.next(Uint8Array.of(IAC, 251, 1, IAC, IAC, 0x41))
        expect(socket().written).toEqual([])
        expect(output).toEqual([0x24, 0x20, IAC, 251, 1, IAC, IAC, 0x41])
    })

    it('ignores empty chunks before the first data', async () => {
        const { socket } = await connect()
        socket().output$.next(new Uint8Array(0))
        socket().output$.next(Uint8Array.of(IAC, 251, 1))
        expect(socket().written[0]).toBe(IAC)
    })
})
