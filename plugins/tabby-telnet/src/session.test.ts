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

async function connect (options = {}) {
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
    const profile = { type: 'telnet', name: 'x', options: { host: 'h', port: 23, input: {}, scripts: [], ...options } } as unknown as TelnetProfile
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

describe('telnet echo', () => {
    const [WILL, WONT, DO] = [251, 252, 253]
    const ECHO = 1
    const typed = (session: TelnetSession, output: number[], text: string) => {
        output.length = 0
        session.feedFromTerminal(new TextEncoder().encode(text))
        return String.fromCharCode(...output)
    }

    it('echoes locally until the server says it echoes', async () => {
        const { session, socket, output } = await connect({ inputMode: 'local-echo' })
        expect(typed(session, output, 'a')).toBe('a')
        // what busybox telnetd opens with
        socket().output$.next(Uint8Array.of(IAC, DO, ECHO, IAC, DO, 31, IAC, WILL, ECHO, IAC, WILL, 3))
        expect(typed(session, output, 'secret')).toBe('')
        expect(socket().written.slice(-6)).toEqual([...'secret'].map(x => x.charCodeAt(0)))
    })

    it('follows a server that echoes only around the password', async () => {
        const { session, socket, output } = await connect({ inputMode: 'local-echo' })
        socket().output$.next(Uint8Array.of(IAC, DO, ECHO, IAC, WILL, ECHO))
        expect(typed(session, output, 'x')).toBe('')
        socket().output$.next(Uint8Array.of(IAC, WONT, ECHO))
        expect(typed(session, output, 'x')).toBe('x')
        socket().output$.next(Uint8Array.of(IAC, WILL, ECHO))
        expect(typed(session, output, 'x')).toBe('')
    })

    it('does not take over the echo from a server that already echoes', async () => {
        const { session, socket, output } = await connect({ inputMode: null })
        socket().output$.next(Uint8Array.of(IAC, WILL, ECHO, IAC, DO, ECHO))
        expect(typed(session, output, 'x')).toBe('')
    })
})

describe('telnet line by line input', () => {
    const [WILL, WONT] = [251, 252]
    const [ECHO, SGA] = [1, 3]
    const bytes = (text: string) => new TextEncoder().encode(text)
    const str = (data: number[]) => String.fromCharCode(...data)

    async function open (options = {}) {
        const c = await connect({ inputMode: 'readline', ...options })
        await new Promise(resolve => setTimeout(resolve))
        const receive = (...data: (number | string)[]) => c.socket().output$.next(
            Uint8Array.from(data.flatMap(x => typeof x === 'string' ? [...bytes(x)] : [x])))
        /** Types `text`; returns what was shown and what was sent */
        const type = (text: string) => {
            c.output.length = 0
            c.socket().written.length = 0
            c.session.feedFromTerminal(bytes(text))
            return { shown: str(c.output), sent: str(c.socket().written) }
        }
        return { ...c, receive, type }
    }

    it('hands the keys to a server that echoes and takes single keys', async () => {
        const { receive, type } = await open()
        receive(IAC, WILL, ECHO, IAC, WILL, SGA, 'login: ')
        expect(type('se\x7f\x1b[A')).toEqual({ shown: '', sent: 'se\x7f\x1b[A' })
        expect(type('\r')).toEqual({ shown: '', sent: '\r\n' })
    })

    it('lets a shell redraw its line', async () => {
        const { receive, output } = await open({ outputNewlines: 'crlf' })
        receive(IAC, WILL, SGA, 'a\rb')
        expect(str(output)).toBe('a\r\nb')
        receive(IAC, WILL, ECHO)
        output.length = 0
        receive('$ \r$ ls\r\nx\ny')
        expect(str(output)).toBe('$ \r$ ls\r\nx\r\ny')
    })

    it('ends lines the way the profile says', async () => {
        const { receive, type } = await open({ inputNewlines: 'cr' })
        receive(IAC, WILL, ECHO, IAC, WILL, SGA)
        expect(type('a\r').sent).toBe('a\r')
    })

    it('hides a password from a server that takes whole lines, and keeps it out of the history', async () => {
        const { receive, type } = await open()
        receive(IAC, WILL, SGA, IAC, WONT, SGA, 'Name: ')
        expect(type('bob\r').sent).toBe('bob\n')
        receive(IAC, WILL, ECHO, 'Password: ')
        expect(type('secreT\x7ft\r')).toEqual({ shown: '', sent: 'secret\n' })
        receive(IAC, WONT, ECHO, 'Welcome')
        const up = type('\x1b[A')
        expect(up.shown).toContain('bob')
        expect(up.shown).not.toContain('secret')
    })

    it('drops an unfinished password when the server takes over the prompt', async () => {
        const { receive, type } = await open()
        receive(IAC, WILL, ECHO, 'Password: ')
        type('secr')
        receive(IAC, WONT, ECHO, 'Timed out')
        const after = type('x\r')
        expect(after.sent).toBe('x\n')
        expect(after.shown).not.toContain('secr')
    })

    it('passes on what was typed ahead', async () => {
        const { socket, receive, type } = await open()
        receive(IAC, WONT, ECHO)
        type('ro')
        socket().written.length = 0
        receive(IAC, WILL, SGA, IAC, WILL, ECHO)
        expect(str(socket().written)).toContain('ro')
        expect(type('ot\r').sent).toBe('ot\r\n')
    })

    it('leaves servers that never negotiate the echo alone', async () => {
        const { receive, type } = await open()
        receive('hello')
        const typed = type('ls\r')
        expect(typed.sent).toBe('ls\n')
        expect(typed.shown).toContain('> ls')
    })
})
