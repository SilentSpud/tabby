/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Emulates the app's `stream_*`, `tcp_*` and `serial_*` commands on top of Node's real `net`,
 * following the same contract (CONTRACTS 2.1): raw output on the data channel, `{event, data,
 * position}` on the event channel, ids returned by the opening command.
 *
 * `dataDelayMs` delays output relative to events, reproducing the cross-channel reordering
 * Tauri can produce for large raw messages. `writeJitterMs` processes `stream_write` calls after
 * a random delay, as concurrent Rust command handlers could.
 */
import * as net from 'net'
import type { IPCChannel, IPCChannelConstructor, InvokeOptionsLike, TauriIPC } from '../src/ipc'

type ChannelLike<T> = Pick<IPCChannel<T>, 'onmessage'>

interface MockStream {
    write (data: Uint8Array): Promise<void>
    end (): void
    destroy (): void
    data: ChannelLike<any>
    events: ChannelLike<any>
    sent: number
    acked: number
}

export interface MockOptions {
    dataDelayMs?: number
    writeJitterMs?: number
}

function rejectWith (kind: string, message: string): Promise<never> {
    return Promise.reject({ kind, message })
}

export class MockBackend implements TauriIPC {
    calls: { cmd: string, args: any }[] = []
    streams = new Map<number, MockStream>()
    servers = new Map<number, { server: net.Server, events: ChannelLike<any> }>()
    pending = new Map<number, net.Socket>()
    socksTargets: { host: string, port: number }[] = []
    serialPorts = [{ path: '/dev/ttyMOCK0', manufacturer: 'Mock', portType: 'usb' }]
    private nextId = 1

    constructor (public options: MockOptions = {}) { }

    Channel = class {
        static nextId = 1
        id = (this.constructor as any).nextId++
        constructor (public onmessage: (message: any) => void = () => undefined) { }
    } as unknown as IPCChannelConstructor

    invoke = async <T>(cmd: string, args?: unknown, options?: InvokeOptionsLike): Promise<T> => {
        this.calls.push({ cmd, args })
        const a = args as any
        switch (cmd) {
            case 'stream_write': {
                const id = Number(options?.headers['x-stream-id'])
                const stream = this.streams.get(id)
                if (!stream) {
                    return rejectWith('notFound', `no stream with id ${id}`)
                }
                if (this.options.writeJitterMs) {
                    await new Promise(r => setTimeout(r, Math.random() * this.options.writeJitterMs!))
                }
                await stream.write(args as Uint8Array)
                return undefined as T
            }
            case 'stream_end':
                this.streams.get(a.id)?.end()
                return undefined as T
            case 'stream_close':
                this.streams.get(a.id)?.destroy()
                return undefined as T
            case 'stream_ack': {
                const stream = this.streams.get(a.id)
                if (stream) {
                    stream.acked += a.bytes
                }
                return undefined as T
            }
            case 'tcp_connect':
                return this.tcpConnect(a) as Promise<T>
            case 'tcp_listen':
                return this.tcpListen(a) as Promise<T>
            case 'tcp_accept': {
                const socket = this.pending.get(a.pendingId)
                if (!socket) {
                    return rejectWith('notFound', 'no pending connection')
                }
                this.pending.delete(a.pendingId)
                const id = this.attachSocket(socket, a.onData, a.onEvent)
                socket.resume()
                return { id } as T
            }
            case 'tcp_reject':
                this.pending.get(a.pendingId)?.destroy()
                this.pending.delete(a.pendingId)
                return undefined as T
            case 'tcp_unlisten': {
                const entry = this.servers.get(a.listenerId)
                this.servers.delete(a.listenerId)
                entry?.server.close()
                entry?.events.onmessage({ event: 'closed' })
                return undefined as T
            }
            case 'serial_list':
                return this.serialPorts as T
            case 'serial_open':
                return this.serialOpen(a) as Promise<T>
            case 'serial_update':
                return (this.streams.has(a.id) ? undefined : rejectWith('notFound', 'no open serial port')) as T
            default:
                return rejectWith('unknown', `unexpected command ${cmd}`)
        }
    }

    private deliver (stream: MockStream, bytes: Buffer): void {
        stream.sent += bytes.length
        const copy = new Uint8Array(bytes).buffer
        if (this.options.dataDelayMs) {
            setTimeout(() => stream.data.onmessage(copy), this.options.dataDelayMs)
        } else {
            stream.data.onmessage(copy)
        }
    }

    private attachSocket (socket: net.Socket, data: ChannelLike<any>, events: ChannelLike<any>): number {
        const id = this.nextId++
        const stream: MockStream = {
            data,
            events,
            sent: 0,
            acked: 0,
            write: bytes => new Promise((resolve, reject) => socket.write(bytes, e => e ? reject({ kind: 'io', message: e.message }) : resolve())),
            end: () => socket.end(),
            destroy: () => socket.destroy(),
        }
        this.streams.set(id, stream)
        socket.on('data', chunk => this.deliver(stream, chunk))
        socket.on('end', () => events.onmessage({ event: 'end', position: stream.sent }))
        socket.on('error', e => events.onmessage({ event: 'error', data: { message: e.message }, position: stream.sent }))
        socket.on('close', () => {
            this.streams.delete(id)
            events.onmessage({ event: 'closed', position: stream.sent })
        })
        return id
    }

    private tcpConnect (a: any): Promise<any> {
        return new Promise((resolve, reject) => {
            const socket = a.path
                ? net.connect({ path: a.path, allowHalfOpen: true })
                : net.connect({ host: a.host, port: a.port, allowHalfOpen: true })
            socket.pause()
            socket.once('error', e => reject({ kind: 'io', message: e.message }))
            socket.once('connect', () => {
                socket.removeAllListeners('error')
                const id = this.attachSocket(socket, a.onData, a.onEvent)
                socket.resume()
                resolve({
                    id,
                    remoteAddress: socket.remoteAddress,
                    remotePort: socket.remotePort,
                    localAddress: socket.localAddress,
                    localPort: socket.localPort,
                })
            })
        })
    }

    private tcpListen (a: any): Promise<any> {
        return new Promise((resolve, reject) => {
            const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true })
            const listenerId = this.nextId++
            server.on('connection', socket => {
                const pendingId = this.nextId++
                this.pending.set(pendingId, socket)
                const target = a.protocol === 'socks5' ? this.socksTargets.shift() : undefined
                a.onConnection.onmessage({
                    event: 'connection',
                    data: {
                        pendingId,
                        remoteAddress: socket.remoteAddress,
                        remotePort: socket.remotePort,
                        targetAddress: target?.host,
                        targetPort: target?.port,
                    },
                })
            })
            server.once('error', e => reject({ kind: 'io', message: e.message }))
            server.listen(a.port, a.host, () => {
                this.servers.set(listenerId, { server, events: a.onConnection })
                const address = server.address() as net.AddressInfo
                resolve({ listenerId, host: address.address, port: address.port })
            })
        })
    }

    /** A loopback "device": everything written comes back, upper-cased. */
    private async serialOpen (a: any): Promise<any> {
        if (!this.serialPorts.some(p => p.path === a.path)) {
            return rejectWith('noDevice', `no such device: ${a.path}`)
        }
        if (a.stopBits === 1.5) {
            return rejectWith('unsupported', '1.5 stop bits are not supported')
        }
        const id = this.nextId++
        let closed = false
        const stream: MockStream = {
            data: a.onData,
            events: a.onEvent,
            sent: 0,
            acked: 0,
            write: async bytes => {
                const echo = Buffer.from(Buffer.from(bytes).toString('latin1').toUpperCase(), 'latin1')
                setTimeout(() => this.deliver(stream, echo))
            },
            end: () => undefined,
            destroy: () => {
                if (!closed) {
                    closed = true
                    this.streams.delete(id)
                    setTimeout(() => stream.events.onmessage({ event: 'closed', position: stream.sent }), 5)
                }
            },
        }
        this.streams.set(id, stream)
        return { id }
    }
}
