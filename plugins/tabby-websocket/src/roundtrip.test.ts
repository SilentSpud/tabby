// @vitest-environment node
// Sessions against a real WebSocket server on localhost, through Node's own `WebSocket` client
import { afterEach, describe, expect, it } from 'vitest'
import { Backend, Injector, LogService, TranslateService, concatBytes } from 'tabby-core'
import { WebSocketCredentialService } from './credentials'
import { WebSocketSession } from './session'
import type { WebSocketProfile } from './api'
import type { PageWebSocketFactory } from './transport'

// The frontend's tsconfig has no Node types, so Node's modules come in untyped
const nodeModule = (name: string): Promise<any> => import(/* @vite-ignore */ name)

interface Peer {
    send (data: string|Uint8Array): void
    close (code: number, reason: string): void
}

type Handler = (peer: Peer, message: string|Uint8Array) => void

const encode = (s: string) => new TextEncoder().encode(s)

/** Just enough of RFC 6455 for unfragmented frames under 64 KiB */
async function startServer (onMessage: Handler, onOpen?: (peer: Peer) => void): Promise<{ server: any, port: number }> {
    const { createHash } = await nodeModule('node:crypto')
    const { createServer } = await nodeModule('node:http')
    const server = createServer()
    server.on('upgrade', (req: any, socket: any) => {
        const key = req.headers['sec-websocket-key'] as string
        const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
        const offered = (req.headers['sec-websocket-protocol'] as string|undefined)?.split(',').map(x => x.trim())
        const protocol = offered?.[0] ?? null
        socket.write([
            'HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`,
            ...protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : [], '', '',
        ].join('\r\n'))
        const frame = (opcode: number, payload: Uint8Array) => {
            const header = payload.length < 126
                ? Uint8Array.of(0x80 | opcode, payload.length)
                : Uint8Array.of(0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff)
            socket.write(concatBytes([header, payload]))
        }
        const peer: Peer = {
            send: data => frame(typeof data === 'string' ? 1 : 2, typeof data === 'string' ? encode(data) : data),
            close: (code, reason) => frame(8, concatBytes([Uint8Array.of(code >> 8, code & 0xff), encode(reason)])),
        }
        let buffer: Uint8Array = new Uint8Array(0)
        socket.on('data', (chunk: Uint8Array) => {
            buffer = concatBytes([buffer, new Uint8Array(chunk)])
            while (buffer.length >= 6) {
                const opcode = buffer[0] & 0x0f
                let length = buffer[1] & 0x7f
                let offset = 2
                if (length === 126) {
                    length = (buffer[2] << 8) | buffer[3]
                    offset = 4
                }
                if (buffer.length < offset + 4 + length) {
                    return
                }
                const mask = buffer.slice(offset, offset + 4)
                const payload = buffer.slice(offset + 4, offset + 4 + length).map((b, i) => b ^ mask[i % 4])
                buffer = buffer.slice(offset + 4 + length)
                if (opcode === 1) {
                    onMessage(peer, new TextDecoder().decode(payload))
                } else if (opcode === 2) {
                    onMessage(peer, payload)
                } else if (opcode === 8) {
                    frame(8, payload.subarray(0, 2))
                    socket.end()
                }
            }
        })
        onOpen?.(peer)
    })
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })))
}

const logged: string[] = []
const log = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
const logger = { debug: log, info: log, warn: log, error: log, log }
const translate = {
    instant: (key: string, params?: Record<string, unknown>) => key.replace(/\{(\w+)\}/g, (_, name) => String((params?.[name] as string|number|undefined) ?? '')),
}

function makeSession (options: Partial<WebSocketProfile['options']>, credential: string|null = null) {
    const injector = Injector.create([
        { provide: LogService, useValue: { create: () => logger } },
        { provide: TranslateService, useValue: translate },
        // No `openWebSocket`: the page transport, as in Tabby Web
        { provide: Backend, useValue: { streams: {} } },
        { provide: WebSocketCredentialService, useValue: { load: async () => credential } },
    ])
    const profile = {
        type: 'websocket',
        name: 'x',
        options: { url: '', mode: 'raw', input: {}, scripts: [], ...options },
    } as unknown as WebSocketProfile
    const session = new WebSocketSession(injector, profile, globalThis.WebSocket as unknown as PageWebSocketFactory)
    const output: string[] = []
    const messages: string[] = []
    session.middleware.outputToTerminal$.subscribe(data => output.push(new TextDecoder().decode(data)))
    session.serviceMessage$.subscribe(msg => messages.push(msg))
    return { session, output, messages }
}

async function until (condition: () => boolean) {
    for (let i = 0; i < 200 && !condition(); i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(condition()).toBe(true)
}

let servers: any[] = []
afterEach(() => {
    for (const server of servers) {
        server.closeAllConnections()
        server.close()
    }
    servers = []
})

describe('WebSocket sessions over a real socket', () => {
    it('raw mode echoes text and binary both ways', async () => {
        const received: (string|Uint8Array)[] = []
        const { server, port } = await startServer((peer, message) => {
            received.push(message)
            peer.send(typeof message === 'string' ? `echo:${message}` : message)
        })
        servers.push(server)
        const { session, output } = makeSession({ url: `ws://127.0.0.1:${port}/attach`, subprotocol: 'attach' })
        await session.start()
        session.write(new TextEncoder().encode('ls\r'))
        session.write(Uint8Array.of(0xff, 0x00))
        await until(() => output.join('').includes('echo:ls'))
        await until(() => received.length === 2)
        expect(received[0]).toBe('ls\r')
        expect(typeof received[1] !== 'string' && [...received[1]]).toEqual([0xff, 0x00])
        session.destroy()
    })

    it('ttyd mode authenticates, resizes and unwraps output', async () => {
        const received: string[] = []
        const { server, port } = await startServer((peer, message) => {
            const text = typeof message === 'string' ? message : new TextDecoder().decode(message)
            received.push(text)
            if (text.startsWith('{')) {
                peer.send(encode('1bash (host)'))
                peer.send(encode('0$ '))
            }
        })
        servers.push(server)
        const { session, output } = makeSession({ url: `ws://127.0.0.1:${port}/ws`, mode: 'ttyd' }, 'user:pass')
        session.resize(100, 30)
        await session.start()
        await until(() => output.join('').includes('$ '))
        expect(output.join('')).toContain('\x1b]0;bash (host)\x07')
        expect(JSON.parse(received[0])).toEqual({ AuthToken: btoa('user:pass'), columns: 100, rows: 30 })
        session.write(new TextEncoder().encode('x'))
        session.resize(120, 40)
        await until(() => received.length === 3)
        expect(received.slice(1)).toEqual(['0x', '1{"columns":120,"rows":40}'])
        session.destroy()
    })

    it('never shows or logs a credential the server echoes as its subprotocol', async () => {
        const { server, port } = await startServer(() => { })
        servers.push(server)
        const { session, messages } = makeSession({ url: `ws://127.0.0.1:${port}`, auth: 'subprotocol' }, 's3cret')
        logged.length = 0
        await session.start()
        expect(messages).toContain('Connected')
        expect([...messages, ...logged].some(m => m.includes('s3cret'))).toBe(false)
        session.destroy()
    })

    it('shows a configured subprotocol the server chose', async () => {
        const { server, port } = await startServer(() => { })
        servers.push(server)
        const { session, messages } = makeSession({ url: `ws://127.0.0.1:${port}`, subprotocol: 'attach', auth: 'subprotocol' }, 's3cret')
        await session.start()
        expect(messages).toContain('Connected (attach)')
        session.destroy()
    })

    it('reports the close frame and ends the session', async () => {
        const { server, port } = await startServer(() => { }, peer => setTimeout(() => peer.close(4001, 'bye'), 50))
        servers.push(server)
        const { session, messages } = makeSession({ url: `ws://127.0.0.1:${port}` })
        let destroyed = false
        session.destroyed$.subscribe(() => { destroyed = true })
        await session.start()
        await until(() => destroyed)
        expect(messages).toContain('Connection closed ({reason})'.replace('{reason}', '4001: bye'))
        expect(session.open).toBe(false)
    })

    it('closes a socket that connects after the session ended', async () => {
        let closed = false
        const { server, port } = await startServer(() => { })
        servers.push(server)
        server.on('upgrade', (_req: any, socket: any) => socket.on('close', () => { closed = true }))
        const { session, messages } = makeSession({ url: `ws://127.0.0.1:${port}` })
        const started = session.start()
        session.destroy()
        await started
        await until(() => closed)
        expect(messages).not.toContain('Connected')
    })

    it('fails to start when nothing listens', async () => {
        const { server, port } = await startServer(() => { })
        server.close()
        const { session, messages } = makeSession({ url: `ws://127.0.0.1:${port}` })
        await expect(session.start()).rejects.toThrow()
        expect(messages.some(m => m.includes('Connection failed'))).toBe(true)
    })
})
