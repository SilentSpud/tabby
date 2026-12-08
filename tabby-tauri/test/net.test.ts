/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as nodeNet from 'net'
import { MockBackend } from './mockBackend'
import { setTransport } from '../src/io/transport'
import { Socket, createServer, createSocksServer, createConnection } from '../src/net'

function once<T = any> (emitter: { once (event: string, fn: (...args: any[]) => void): unknown }, event: string): Promise<T> {
    return new Promise(resolve => emitter.once(event, (arg: T) => resolve(arg)))
}

async function nodeServer (handler: (socket: nodeNet.Socket) => void, options: nodeNet.ServerOpts = {}): Promise<{ port: number, server: nodeNet.Server }> {
    const server = nodeNet.createServer(options, handler)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as nodeNet.AddressInfo).port, server }
}

function concat (chunks: Uint8Array[]): Buffer {
    return Buffer.concat(chunks.map(c => Buffer.from(c)))
}

afterEach(() => setTransport(null))

test('telnet-style client: connect, write, receive, remote close', async () => {
    const backend = new MockBackend()
    setTransport(backend)
    const { port, server } = await nodeServer(s => {
        s.on('data', d => {
            s.write(Buffer.concat([Buffer.from('echo:'), d]))
            s.end()
        })
    })

    const socket = new Socket()
    const chunks: Uint8Array[] = []
    socket.on('data', d => chunks.push(d))
    const connected = new Promise<void>(resolve => socket.connect(port, '127.0.0.1', resolve))
    await connected
    assert.equal(socket.remoteAddress, '127.0.0.1')
    assert.equal(socket.remotePort, port)
    socket.write(new Uint8Array([0xff, 0xfb, 0x01]))
    const hadError = await once<boolean>(socket, 'close')
    assert.equal(hadError, false)
    assert.deepEqual([...concat(chunks)], [...Buffer.from('echo:'), 0xff, 0xfb, 0x01])
    assert.ok(socket.readableEnded)
    assert.ok(socket.writableEnded, 'allowHalfOpen=false ends our side on remote end')
    // Every delivered byte was acknowledged.
    await new Promise(r => setTimeout(r, 10))
    const acks = backend.calls.filter(c => c.cmd.endsWith('stream_ack')).reduce((n, c) => n + c.args.bytes, 0)
    assert.equal(acks, 5 + 3)
    server.close()
})

test('end/close wait for data delivered late on the data channel', async () => {
    setTransport(new MockBackend({ dataDelayMs: 30 }))
    const payload = Buffer.alloc(200_000, 7)
    const { port, server } = await nodeServer(s => s.end(payload))
    const socket = createConnection(port, '127.0.0.1')
    const order: string[] = []
    let received = 0
    socket.on('data', d => {
        received += d.byteLength
        if (!order.includes('data')) {
            order.push('data')
        }
    })
    socket.on('end', () => order.push(`end@${received}`))
    await once(socket, 'close')
    order.push(`close@${received}`)
    assert.deepEqual(order, ['data', `end@${payload.length}`, `close@${payload.length}`])
    server.close()
})

test('writes keep their order when the backend handles them concurrently', async () => {
    setTransport(new MockBackend({ writeJitterMs: 5 }))
    const received: Buffer[] = []
    let done!: () => void
    const finished = new Promise<void>(r => (done = r))
    const { port, server } = await nodeServer(s => {
        s.on('data', d => received.push(d))
        s.on('end', done)
    })
    const socket = new Socket()
    socket.connect({ port, host: '127.0.0.1' })
    // As in Node, the remote end (and so `close`) is only seen once the socket reads.
    socket.on('data', () => undefined)
    // Written before the connection is established: queued until then.
    for (let i = 0; i < 50; i++) {
        socket.write(`${i},`)
    }
    socket.end()
    await finished
    assert.equal(Buffer.concat(received).toString(), Array.from({ length: 50 }, (_, i) => `${i},`).join(''))
    await once(socket, 'close')
    server.close()
})

test('paused sockets buffer data and acknowledge only what is consumed', async () => {
    const backend = new MockBackend()
    setTransport(backend)
    const { port, server } = await nodeServer(s => s.write('hello'))
    const socket = new Socket()
    socket.connect(port, '127.0.0.1')
    await once(socket, 'connect')
    socket.pause()
    const chunks: Uint8Array[] = []
    socket.on('data', d => chunks.push(d))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(chunks.length, 0, 'no data while paused')
    assert.equal(backend.calls.filter(c => c.cmd.endsWith('stream_ack')).length, 0)
    socket.resume()
    await new Promise(r => setTimeout(r, 10))
    assert.equal(concat(chunks).toString(), 'hello')
    assert.equal(backend.calls.filter(c => c.cmd.endsWith('stream_ack')).reduce((n, c) => n + c.args.bytes, 0), 5)
    socket.destroy()
    await once(socket, 'close')
    server.close()
})

test('connection errors are reported as error then close', async () => {
    setTransport(new MockBackend())
    const { port, server } = await nodeServer(() => undefined)
    await new Promise<void>(r => server.close(() => r()))
    const socket = new Socket()
    const errors: Error[] = []
    socket.on('error', e => errors.push(e))
    socket.connect(port, '127.0.0.1')
    const hadError = await once<boolean>(socket, 'close')
    assert.equal(hadError, true)
    assert.equal(errors.length, 1)
    assert.equal((errors[0] as any).kind, 'io')
    // Writing to a destroyed socket fails asynchronously.
    const writeError = new Promise<Error | undefined>(resolve => socket.write('x', resolve))
    assert.equal(socket.write('y'), false)
    assert.ok(await writeError)
})

test('half-open sockets keep writing after the remote end (forward bridge)', async () => {
    setTransport(new MockBackend())
    const replies: Buffer[] = []
    let remoteDone!: () => void
    const remoteFinished = new Promise<void>(r => (remoteDone = r))
    const { port, server } = await nodeServer(s => {
        s.on('data', d => replies.push(d))
        s.on('end', remoteDone)
        s.end('request')
    }, { allowHalfOpen: true })
    const socket = new Socket({ allowHalfOpen: true })
    socket.connect(port, '127.0.0.1')
    socket.on('data', () => undefined)
    await once(socket, 'end')
    assert.equal(socket.writableEnded, false)
    socket.write('response')
    socket.end()
    await Promise.all([once(socket, 'close'), remoteFinished])
    assert.equal(Buffer.concat(replies).toString(), 'response')
    server.close()
})

test('server: accept connections, address(), close', async () => {
    setTransport(new MockBackend())
    const server = createServer(socket => {
        socket.on('data', d => socket.write(d))
        socket.on('end', () => socket.end())
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()!
    assert.equal(address.address, '127.0.0.1')
    assert.ok(address.port > 0)

    const client = nodeNet.connect(address.port, '127.0.0.1')
    // Data sent right away, before the shim accepted the connection, must not be lost.
    client.write('ping')
    client.end()
    const chunks: Buffer[] = []
    client.on('data', d => chunks.push(d))
    await once(client, 'close')
    assert.equal(Buffer.concat(chunks).toString(), 'ping')

    const closed = once(server, 'close')
    server.close()
    await closed
    assert.equal(server.listening, false)
})

test('server: connection socket carries the remote address', async () => {
    setTransport(new MockBackend())
    const server = createServer()
    const connection = once<Socket>(server, 'connection')
    server.listen({ port: 0, host: '127.0.0.1' })
    await once(server, 'listening')
    const client = nodeNet.connect(server.address()!.port, '127.0.0.1')
    await once(client, 'connect')
    const socket = await connection
    assert.equal(socket.remoteAddress, '127.0.0.1')
    assert.equal(socket.remotePort, client.localPort)
    socket.destroy()
    client.destroy()
    server.close()
})

test('SOCKS server hands targets to the handler; accept and reject', async () => {
    const backend = new MockBackend()
    setTransport(backend)
    backend.socksTargets.push({ host: 'example.org', port: 443 }, { host: '10.0.0.1', port: 22 })
    const seen: any[] = []
    const accepted: Socket[] = []
    const server = createSocksServer((info, accept, reject) => {
        seen.push(info)
        if (info.dstPort === 443) {
            const s = accept()
            s.on('data', d => s.write(d))
            accepted.push(s)
        } else {
            reject()
        }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = server.address()!.port

    const ok = nodeNet.connect(port, '127.0.0.1')
    ok.write('tunnelled')
    const echoed = await once<Buffer>(ok, 'data')
    assert.equal(echoed.toString(), 'tunnelled')

    const refused = nodeNet.connect(port, '127.0.0.1')
    refused.on('error', () => undefined)
    await once(refused, 'close')

    assert.deepEqual(seen.map(x => [x.dstAddr, x.dstPort, x.srcAddr]), [['example.org', 443, '127.0.0.1'], ['10.0.0.1', 22, '127.0.0.1']])
    assert.equal(accepted.length, 1)
    ok.destroy()
    server.close()
    const rejects = backend.calls.filter(c => c.cmd === 'plugin:tabby-net|tcp_reject')
    assert.equal(rejects.length, 1)
})

test('connect forms map to tcp_connect arguments', async () => {
    const backend = new MockBackend()
    setTransport(backend)
    const { port, server } = await nodeServer(s => s.end())
    for (const s of [
        new Socket().connect(port, '127.0.0.1'),
        new Socket().connect({ port, host: '127.0.0.1' }),
        createConnection({ port, host: '127.0.0.1' }),
    ]) {
        s.on('data', () => undefined)
        await once(s, 'close')
    }
    const connects = backend.calls.filter(c => c.cmd === 'plugin:tabby-net|tcp_connect')
    assert.equal(connects.length, 3)
    for (const c of connects) {
        assert.equal(c.args.host, '127.0.0.1')
        assert.equal(c.args.port, port)
        assert.ok(c.args.onData && c.args.onEvent)
    }
    new Socket().connect({ path: '/tmp/.X11-unix/X99-nonexistent' }).on('error', () => undefined)
    await new Promise(r => setTimeout(r, 20))
    assert.equal(backend.calls.filter(c => c.cmd === 'plugin:tabby-net|tcp_connect').at(-1)!.args.path, '/tmp/.X11-unix/X99-nonexistent')
    server.close()
})
