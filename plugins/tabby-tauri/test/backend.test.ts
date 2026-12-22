import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { firstValueFrom, toArray } from 'rxjs'
import { BackendError } from 'tabby-core'
import * as nodeNet from 'net'
import { TauriBackend, TauriStream, toUint8Array } from '../src/backend'
import { ACK_BATCH, ACK_IDLE_DELAY } from '../src/streamClient'
import { MockBackend } from './mockBackend'

interface Call { cmd: string, args: any, options?: any }

/** A fake of `@tauri-apps/api/core`: records invokes, lets tests push Channel messages */
class MockIPC {
    calls: Call[] = []
    channels: MockChannel[] = []
    handlers: Record<string, (args: any, call: Call) => any> = {}

    Channel = (() => {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const ipc = this
        return class {
            id: number
            onmessage: (message: any) => void
            constructor (onmessage?: (message: any) => void) {
                this.id = ipc.channels.length
                this.onmessage = onmessage ?? (() => null)
                ipc.channels.push(this as MockChannel)
            }
        }
    })()

    invoke = async (cmd: string, args?: any, options?: any): Promise<any> => {
        const c = { cmd, args, options }
        this.calls.push(c)
        const handler = this.handlers[cmd] as ((args: any, call: Call) => any)|undefined
        return handler ? handler(args, c) : null
    }

    callsTo (cmd: string): Call[] {
        return this.calls.filter(c => c.cmd === cmd)
    }
}

interface MockChannel { id: number, onmessage: (message: any) => void }

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const bytes = (...values: number[]) => new Uint8Array(values)
const ab = (...values: number[]) => new Uint8Array(values).buffer

describe('TauriBackend streams', () => {
    let ipc: MockIPC
    let backend: TauriBackend

    beforeEach(() => {
        ipc = new MockIPC()
        backend = new TauriBackend(ipc as any)
    })

    it('spawns a PTY with the contract payload and channels', async () => {
        ipc.handlers.pty_spawn = () => ({ id: 7, pid: 1234 })
        const pty = await backend.streams.openPty({ command: '/bin/sh', args: ['-l'], cwd: '/tmp', env: { A: 'b' }, cols: 80, rows: 24 })
        assert.equal(pty.id, 7)
        assert.equal(pty.pid, 1234)
        assert.equal(pty.conpty, undefined)
        const [spawn] = ipc.callsTo('pty_spawn')
        assert.deepEqual(
            { ...spawn.args, onData: undefined, onEvent: undefined },
            { command: '/bin/sh', args: ['-l'], cwd: '/tmp', env: { A: 'b' }, cols: 80, rows: 24, useConptyDll: false, elevated: false, onData: undefined, onEvent: undefined },
        )
        assert.equal(spawn.args.onData, ipc.channels[0])
        assert.equal(spawn.args.onEvent, ipc.channels[1])
    })

    it('reports the ConPTY the PTY was spawned on', async () => {
        ipc.handlers.pty_spawn = () => ({ id: 9, pid: 5, conpty: 'system' })
        const pty = await backend.streams.openPty({ command: 'cmd.exe', args: [], env: {}, cols: 80, rows: 24, useConptyDll: true })
        assert.equal(pty.conpty, 'system')
    })

    it('asks for an elevated PTY when told to', async () => {
        ipc.handlers.pty_spawn = () => ({ id: 8, pid: 99 })
        await backend.streams.openPty({ command: 'cmd.exe', args: [], env: {}, cols: 80, rows: 24, elevated: true })
        assert.equal(ipc.callsTo('pty_spawn')[0].args.elevated, true)
    })

    it('delivers output that arrived before anyone subscribed, as Uint8Array', async () => {
        ipc.handlers.pty_spawn = () => {
            // Output can race the command's reply
            ipc.channels[0].onmessage(ab(1, 2))
            ipc.channels[1].onmessage({ event: 'cwd', data: { path: '/x' } })
            return { id: 1, pid: 2 }
        }
        const pty = await backend.streams.openPty({ command: 'sh', args: [], env: {}, cols: 1, rows: 1 })
        ipc.channels[0].onmessage(ab(3))
        ipc.channels[0].onmessage([4, 5]) // JSON fallback

        const received: Uint8Array[] = []
        pty.output$.subscribe(x => received.push(x))
        const events: any[] = []
        pty.events$.subscribe(x => events.push(x))
        ipc.channels[0].onmessage(ab(6))

        assert.deepEqual(received.map(x => [...x]), [[1, 2], [3], [4, 5], [6]])
        for (const chunk of received) {
            assert.equal(Object.getPrototypeOf(chunk), Uint8Array.prototype)
        }
        assert.deepEqual(events, [{ event: 'cwd', data: { path: '/x' } }])
    })

    it('batches acknowledgements until enough are pending or a moment passed', async () => {
        ipc.handlers.pty_spawn = () => ({ id: 3, pid: 1 })
        const pty = await backend.streams.openPty({ command: 'sh', args: [], env: {}, cols: 1, rows: 1 })
        pty.ack(100)
        pty.ack(50)
        pty.ack(0)
        await tick()
        assert.equal(ipc.callsTo('stream_ack').length, 0)
        await sleep(ACK_IDLE_DELAY + 5)
        assert.deepEqual(ipc.callsTo('stream_ack').map(c => c.args), [{ id: 3, bytes: 150 }])
        pty.ack(10)
        pty.ack(ACK_BATCH)
        assert.equal(ipc.callsTo('stream_ack').length, 1)
        await tick()
        assert.deepEqual(ipc.callsTo('stream_ack').map(c => c.args), [{ id: 3, bytes: 150 }, { id: 3, bytes: ACK_BATCH + 10 }])
        await sleep(ACK_IDLE_DELAY + 5)
        assert.equal(ipc.callsTo('stream_ack').length, 2, 'the batch took the idle timer\'s bytes along')
    })

    it('writes raw bytes with the stream id header, and maps resize/kill/close', async () => {
        ipc.handlers.serial_open = () => ({ id: 9 })
        const stream = await backend.streams.openSerial({
            path: '/dev/ttyUSB0', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, xon: false, xoff: false, xany: false,
        })
        const payload = Buffer.from('hi')
        await stream.write(payload)
        const [write] = ipc.callsTo('stream_write')
        assert.ok(write.args instanceof Uint8Array)
        assert.deepEqual([...write.args], [104, 105])
        assert.deepEqual(write.options, { headers: { 'x-stream-id': '9' } })

        await stream.resize(100, 30)
        await stream.kill('SIGTERM')
        await stream.kill()
        await stream.close()
        assert.deepEqual(ipc.calls.slice(-4).map(c => [c.cmd, c.args]), [
            ['stream_resize', { id: 9, cols: 100, rows: 30 }],
            ['stream_kill', { id: 9, signal: 'SIGTERM' }],
            ['stream_kill', { id: 9, signal: null }],
            ['stream_close', { id: 9 }],
        ])
        assert.equal(ipc.callsTo('serial_open')[0].args.baudRate, 115200)
    })

    it('completes output, events and closed$ on the closed event', async () => {
        ipc.handlers.tcp_connect = () => ({ id: 5, remoteAddress: '127.0.0.1', remotePort: 23 })
        const stream = await backend.streams.openTcp({ host: 'localhost', port: 23 })
        assert.equal(stream.remoteAddress, '127.0.0.1')
        const output = firstValueFrom(stream.output$.pipe(toArray()))
        const events = firstValueFrom(stream.events$.pipe(toArray()))
        const closed = firstValueFrom(stream.closed$, { defaultValue: 'done' })
        ipc.channels[0].onmessage(ab(65))
        ipc.channels[1].onmessage({ event: 'exit', data: { code: 0 } })
        ipc.channels[1].onmessage({ event: 'closed' })
        assert.deepEqual((await output).map(x => [...x]), [[65]])
        assert.deepEqual(await events, [{ event: 'exit', data: { code: 0 } }, { event: 'closed' }])
        await closed

        // No IPC after close
        const before = ipc.calls.length
        await stream.write(bytes(1))
        stream.ack(5)
        await tick()
        assert.equal(ipc.calls.length, before)
    })

    it('replays buffered output to a subscriber that joins after close', async () => {
        ipc.handlers.tcp_connect = () => ({ id: 6 })
        const stream = await backend.streams.openTcp({ path: '/tmp/.X11-unix/X0' })
        assert.equal(ipc.callsTo('tcp_connect')[0].args.path, '/tmp/.X11-unix/X0')
        ipc.channels[0].onmessage(ab(1))
        ipc.channels[1].onmessage({ event: 'closed' })
        assert.deepEqual((await firstValueFrom(stream.output$.pipe(toArray()))).map(x => [...x]), [[1]])
    })

    it('reports child processes from a boolean or a list', async () => {
        ipc.handlers.pty_spawn = () => ({ id: 1, pid: 10 })
        const pty = await backend.streams.openPty({ command: 'sh', args: [], env: {}, cols: 1, rows: 1 })
        ipc.handlers.pty_has_children = () => false
        ipc.handlers.pty_get_children = () => []
        assert.deepEqual(await pty.getChildProcesses(), [])
        assert.equal(await pty.hasChildren(), false)
        ipc.handlers.pty_has_children = () => true
        assert.equal(await pty.hasChildren(), true)
        // The list names the process (the "still running" close prompt shows it)
        ipc.handlers.pty_get_children = args => [{ pid: 11, ppid: 10, command: 'vim', arguments: [`--id=${args.id}`] }]
        assert.deepEqual(await pty.getChildProcesses(), [{ pid: 11, ppid: 10, command: 'vim', arguments: ['--id=1'] }])
        assert.deepEqual(ipc.callsTo('pty_get_children').at(-1)!.args, { id: 1 })
        // A backend that only answers with a boolean still reports that something runs
        ipc.handlers.pty_get_children = () => true
        assert.deepEqual(await pty.getChildProcesses(), [{ pid: 0, ppid: 10, command: '' }])
        ipc.handlers.pty_get_cwd = args => `/proc/${args.id}`
        assert.equal(await pty.getCwd(), '/proc/1')
        ipc.handlers.pty_get_pid = () => 42
        assert.equal(await pty.getPid(), 42)
        assert.equal(pty.pid, 42)
    })

    it('re-attaches to a live PTY and returns null for a dead one', async () => {
        ipc.handlers.stream_exists = args => args.id === 4
        ipc.handlers.pty_get_pid = () => 99
        assert.equal(await backend.streams.restorePty('3'), null)
        assert.equal(await backend.streams.restorePty('not-a-number'), null)
        const pty = await backend.streams.restorePty('4')
        assert.ok(pty)
        assert.equal(pty.id, 4)
        assert.equal(pty.pid, 99)
        assert.equal(pty.restoreToken, '4')
        const [attach] = ipc.callsTo('stream_attach')
        assert.equal(attach.args.id, 4)
        assert.ok(attach.args.onData && attach.args.onEvent)
    })

    it('accepts and rejects incoming TCP connections', async () => {
        ipc.handlers.tcp_listen = () => ({ listenerId: 2, host: '127.0.0.1', port: 40000 })
        ipc.handlers.tcp_accept = () => ({ id: 77 })
        const listener = await backend.streams.listenTcp({ host: '127.0.0.1', port: 0, protocol: 'socks5' })
        assert.equal(listener.port, 40000)
        assert.equal(ipc.callsTo('tcp_listen')[0].args.protocol, 'socks5')
        const listenChannel = ipc.channels[0]

        listenChannel.onmessage({ event: 'connection', data: { pendingId: 1, remoteAddress: '127.0.0.1', remotePort: 5000, targetAddress: 'example.org', targetPort: 80 } })
        const pendings: any[] = []
        listener.connection$.subscribe(p => pendings.push(p))
        listenChannel.onmessage({ event: 'connection', data: { pendingId: 2, remoteAddress: '127.0.0.1', remotePort: 5001 } })
        assert.equal(pendings.length, 2)
        assert.equal(pendings[0].targetAddress, 'example.org')

        const conn = await pendings[0].accept()
        assert.equal(conn.id, 77)
        assert.equal(conn.remotePort, 5000)
        const [accept] = ipc.callsTo('tcp_accept')
        assert.equal(accept.args.pendingId, 1)
        assert.ok(accept.args.onData && accept.args.onEvent)

        await pendings[1].reject()
        assert.deepEqual(ipc.callsTo('tcp_reject')[0].args, { pendingId: 2 })

        const errors: string[] = []
        listener.error$.subscribe(e => errors.push(e))
        listenChannel.onmessage({ event: 'error', data: { message: 'boom' } })
        assert.deepEqual(errors, ['boom'])

        await listener.close()
        assert.deepEqual(ipc.callsTo('tcp_unlisten')[0].args, { listenerId: 2 })
    })

    it('holds events back until the output before them (position) has arrived', async () => {
        ipc.handlers.tcp_connect = () => ({ id: 5 })
        const stream = await backend.streams.openTcp({ host: 'h', port: 1 })
        const log: string[] = []
        stream.output$.subscribe(x => log.push(`data:${[...x]}`))
        stream.events$.subscribe(e => log.push(e.event))
        // Events overtook the data channel
        ipc.channels[1].onmessage({ event: 'end', position: 3 })
        ipc.channels[1].onmessage({ event: 'error', data: { kind: 'io', message: 'x' }, position: 3 })
        ipc.channels[1].onmessage({ event: 'closed', position: 4 })
        assert.deepEqual(log, [])
        ipc.channels[0].onmessage(ab(1, 2))
        assert.deepEqual(log, ['data:1,2'])
        ipc.channels[0].onmessage(ab(3))
        assert.deepEqual(log, ['data:1,2', 'data:3', 'end', 'error'])
        ipc.channels[0].onmessage(ab(4))
        assert.deepEqual(log, ['data:1,2', 'data:3', 'end', 'error', 'data:4', 'closed'])
    })

    it('holds a stream until the output before the hold arrived, then resumes or releases it', async () => {
        ipc.handlers.tcp_connect = () => ({ id: 5 })
        ipc.handlers.stream_hold = () => 3
        const stream = await backend.streams.openTcp({ host: 'h', port: 1 })
        const log: string[] = []
        stream.output$.subscribe(x => log.push(`data:${[...x]}`))
        stream.events$.subscribe(e => log.push(e.event))
        ipc.channels[0].onmessage(ab(1))
        let held = false
        const holding = stream.hold!().then(() => held = true)
        await tick()
        assert.equal(held, false, 'two bytes sent before the hold are still on their way')
        ipc.channels[0].onmessage(ab(2, 3))
        await holding
        assert.deepEqual(ipc.callsTo('stream_hold')[0].args, { id: 5 })

        // The move failed: positions restart with the replay
        await stream.resume!()
        const [attach] = ipc.callsTo('stream_attach')
        assert.equal(attach.args.id, 5)
        assert.equal(attach.args.onData, ipc.channels[2], 'new channels: message indexes restart')
        assert.equal(attach.args.onEvent, ipc.channels[3])
        ipc.channels[3].onmessage({ event: 'end', position: 1 })
        ipc.channels[2].onmessage(ab(4))
        assert.deepEqual(log, ['data:1', 'data:2,3', 'data:4', 'end'])

        stream.release!()
        ipc.channels[2].onmessage(ab(5))
        stream.ack(10)
        await stream.close()
        await tick()
        assert.deepEqual(log, ['data:1', 'data:2,3', 'data:4', 'end'])
        assert.equal(ipc.callsTo('stream_ack').length, 0)
        assert.equal(ipc.callsTo('stream_close').length, 0, 'a released stream lives on elsewhere')
    })

    it('stops waiting for held output when the stream closed', async () => {
        ipc.handlers.tcp_connect = () => ({ id: 6 })
        ipc.handlers.stream_hold = () => 10
        const stream = await backend.streams.openTcp({ host: 'h', port: 1 })
        const holding = stream.hold!()
        await tick()
        ipc.channels[1].onmessage({ event: 'closed', position: 0 })
        await holding
    })

    it('serializes writes and end, and only sends them once the id is known', async () => {
        let resolveConnect!: (value: unknown) => void
        ipc.handlers.tcp_connect = () => new Promise(resolve => resolveConnect = resolve)
        let release!: () => void
        const gate = new Promise<void>(resolve => release = resolve)
        const order: string[] = []
        ipc.handlers.stream_write = async (args: Uint8Array, c) => {
            if (args[0] === 1) {
                await gate
            }
            order.push(`write:${[...args]}@${c.options.headers['x-stream-id']}`)
        }
        ipc.handlers.stream_end = args => order.push(`end@${args.id}`)
        const opening = backend.streams.openTcp({ host: 'h', port: 1 })
        await tick()
        resolveConnect({ id: 8 })
        const stream = await opening as TauriStream
        const done = Promise.all([stream.write(bytes(1)), stream.write(bytes(2)), stream.end(), stream.write(bytes(3))])
        await tick()
        assert.deepEqual(order, [])
        release()
        await done
        assert.deepEqual(order, ['write:1@8', 'write:2@8', 'end@8', 'write:3@8'])
    })

    it('maps end() errors (PTYs cannot half-close) and fails streams whose open failed', async () => {
        ipc.handlers.pty_spawn = () => ({ id: 1, pid: 1 })
        ipc.handlers.stream_end = () => {
            throw { kind: 'unsupported', message: 'pty streams cannot half-close' }
        }
        const pty = await backend.streams.openPty({ command: 'sh', args: [], env: {}, cols: 1, rows: 1 }) as unknown as TauriStream
        await assert.rejects(pty.end(), (e: any) => e instanceof BackendError && e.kind === 'unsupported')

        ipc.handlers.serial_open = () => {
            throw { kind: 'noDevice', message: 'gone' }
        }
        await assert.rejects(backend.streams.openSerial({
            path: '/dev/x', baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, xon: false, xoff: false, xany: false,
        }), (e: any) => e instanceof BackendError && e.kind === 'noDevice')
    })
})

describe('TauriBackend over the emulated app commands', () => {
    it('round-trips a TCP echo with half-close, acknowledging no output after closed', async () => {
        const app = new MockBackend({ dataDelayMs: 5 })
        const backend = new TauriBackend(app)
        const server = nodeNet.createServer({ allowHalfOpen: true }, socket => {
            socket.pipe(socket)
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const port = (server.address() as nodeNet.AddressInfo).port
        server.unref()

        const stream = await backend.streams.openTcp({ host: '127.0.0.1', port }) as TauriStream & { remotePort?: number }
        assert.equal(stream.remotePort, port)
        const received: number[] = []
        const log: string[] = []
        stream.output$.subscribe(chunk => {
            received.push(...chunk)
            stream.ack(chunk.length)
        })
        stream.events$.subscribe(e => log.push(`${e.event}@${received.length}`))
        const payload = Array.from({ length: 100_000 }, (_, i) => i % 251)
        for (let i = 0; i < payload.length; i += 10_000) {
            stream.write(Uint8Array.from(payload.slice(i, i + 10_000)))
        }
        await stream.end()
        await firstValueFrom(stream.closed$, { defaultValue: null })
        assert.equal(received.length, payload.length)
        assert.deepEqual(received, payload)
        assert.deepEqual(log, [`end@${payload.length}`, `closed@${payload.length}`])
        await sleep(ACK_IDLE_DELAY + 5)
        const acked = app.calls.filter(c => c.cmd === 'stream_ack').reduce((n, c) => n + (c.args as any).bytes, 0)
        // Batched acks still pending at `closed` are pointless and not sent
        assert.ok(acked <= payload.length, String(acked))
        server.close()
    })

    it('opens, writes and closes a serial port', async () => {
        const app = new MockBackend()
        const backend = new TauriBackend(app)
        assert.deepEqual((await backend.streams.listSerialPorts()).map(p => p.path), ['/dev/ttyMOCK0'])
        const port = await backend.streams.openSerial({
            path: '/dev/ttyMOCK0', baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, xon: false, xoff: false, xany: false,
        })
        const output = firstValueFrom(port.output$)
        await port.write(new TextEncoder().encode('at'))
        assert.equal(new TextDecoder().decode(await output), 'AT')
        await port.close()
        await firstValueFrom(port.closed$, { defaultValue: null })
    })
})

describe('TauriBackend commands', () => {
    let ipc: MockIPC
    let backend: TauriBackend

    beforeEach(() => {
        ipc = new MockIPC()
        backend = new TauriBackend(ipc as any)
    })

    it('maps rejections to BackendError', async () => {
        ipc.handlers.config_read = () => { throw { kind: 'io', message: 'permission denied' } }
        await assert.rejects(backend.config.read(), (e: any) => e instanceof BackendError && e.kind === 'io' && e.message === 'permission denied')
        ipc.handlers.config_read = () => { throw 'plain string' }
        await assert.rejects(backend.config.read(), (e: any) => e instanceof BackendError && e.kind === 'unknown' && e.message === 'plain string')
    })

    it('reads and writes files as raw bytes', async () => {
        ipc.handlers.fs_read_file = () => ab(104, 105)
        const data = await backend.fs.readFile('/a', { offset: 10, length: 2 })
        assert.deepEqual([...data], [104, 105])
        assert.deepEqual(ipc.callsTo('fs_read_file')[0].args, { path: '/a', offset: 10, length: 2 })
        assert.equal(await backend.fs.readTextFile('/a'), 'hi')

        await backend.fs.writeFile('/tmp/ä b', 'xy', { append: true, mode: 0o600 })
        const [write] = ipc.callsTo('fs_write_file')
        assert.deepEqual([...write.args], [120, 121])
        assert.deepEqual(write.options.headers, { 'x-path': encodeURIComponent('/tmp/ä b'), 'x-append': '1', 'x-mode': '600' })
        await backend.fs.writeFile('/b', bytes(1, 2))
        assert.deepEqual(ipc.callsTo('fs_write_file')[1].options.headers, { 'x-path': '%2Fb' })
    })

    it('passes camelCase arguments to the contract commands', async () => {
        ipc.handlers.config_read = () => null
        ipc.handlers.fs_exists = () => true
        ipc.handlers.keychain_get = () => 'secret'
        ipc.handlers.os_info = () => ({ platform: 'linux', arch: 'x86_64', release: '6.8', version: '', hostname: 'h', homedir: '/home/u' })
        ipc.handlers.app_info = () => ({ version: '2.0.0', portable: false, configDir: '/c', userPluginsDir: '/p' })

        assert.equal(await backend.config.read(), '')
        await backend.config.write('a: 1')
        assert.equal(await backend.fs.exists('/x'), true)
        await backend.fs.mkdir('/d', { recursive: true })
        await backend.fs.mkdir('/tmp/p', { private: true })
        await backend.fs.remove('/d')
        assert.equal(await backend.keychain.get('Tabby', 'ssh@host'), 'secret')
        await backend.keychain.set('Tabby', 'ssh@host', 'pw')
        assert.equal(await backend.keychain.delete('Tabby', 'ssh@host'), false)
        await backend.system.envVars({ refresh: true })
        await backend.process.spawnDetached({ command: 'code', args: ['/f'] })
        await backend.process.openPath('/f')
        await backend.plugins.install('tabby-foo', '1.0.0')
        await backend.plugins.uninstall('tabby-foo')
        await backend.plugins.search('foo')
        assert.equal((await backend.system.osInfo()).homedir, '/home/u')
        await backend.system.osInfo()
        assert.equal((await backend.system.appInfo()).version, '2.0.0')
        await backend.system.appInfo()

        assert.deepEqual(ipc.calls.map(c => [c.cmd, c.args]), [
            ['config_read', undefined],
            ['config_write', { content: 'a: 1' }],
            ['fs_exists', { path: '/x' }],
            ['fs_mkdir', { path: '/d', recursive: true, private: false }],
            ['fs_mkdir', { path: '/tmp/p', recursive: false, private: true }],
            ['fs_remove', { path: '/d', recursive: false }],
            ['keychain_get', { service: 'Tabby', account: 'ssh@host' }],
            ['keychain_set', { service: 'Tabby', account: 'ssh@host', password: 'pw' }],
            ['keychain_delete', { service: 'Tabby', account: 'ssh@host' }],
            ['env_vars', { refresh: true }],
            ['process_spawn_detached', { command: 'code', args: ['/f'], cwd: null }],
            ['open_path', { path: '/f' }],
            ['plugin_install', { name: 'tabby-foo', version: '1.0.0' }],
            ['plugin_uninstall', { name: 'tabby-foo' }],
            ['plugins_search', { query: 'foo' }],
            // cached after the first call
            ['os_info', undefined],
            ['app_info', undefined],
        ])
    })
})

describe('toUint8Array', () => {
    it('accepts the payload shapes Tauri can deliver', () => {
        assert.deepEqual([...toUint8Array(ab(1, 2))], [1, 2])
        assert.deepEqual([...toUint8Array([3])], [3])
        assert.deepEqual([...toUint8Array('A')], [65])
        const fromBuffer = toUint8Array(Buffer.from([9]))
        assert.equal(Object.getPrototypeOf(fromBuffer), Uint8Array.prototype)
        assert.throws(() => toUint8Array({}), BackendError)
    })
})

describe('TauriBackend fs', () => {
    it('reads a file\'s mtime from fs_stat', async () => {
        const ipc = new MockIPC()
        const stat = { isFile: true, isDirectory: false, isSymlink: false, size: 3 }
        ipc.handlers.fs_stat = () => ({ ...stat, mtimeMs: 1700000000123.5, atimeMs: 1, birthtimeMs: null, mode: null, readonly: false })
        assert.deepEqual(await new TauriBackend(ipc as any).fs.stat('/x'), { ...stat, mode: 0, mtime: 1700000000123.5 })
    })
})

describe('TauriBackend http', () => {
    it('sends requests through http_request with defaults filled in', async () => {
        const ipc = new MockIPC()
        const backend = new TauriBackend(ipc as any)
        ipc.handlers.http_request = () => ({ status: 204, statusText: 'No Content', headers: {}, body: '' })
        const response = await backend.http.request({ url: 'https://example.invalid/x' })
        assert.equal(response.status, 204)
        assert.deepEqual(ipc.callsTo('http_request')[0].args, {
            request: { method: 'GET', url: 'https://example.invalid/x', headers: {}, body: null, timeoutMs: null },
        })
        await backend.http.request({ method: 'PATCH', url: 'https://h/a', headers: { A: 'b' }, body: '{}', timeoutMs: 5 })
        assert.deepEqual(ipc.callsTo('http_request')[1].args.request, { method: 'PATCH', url: 'https://h/a', headers: { A: 'b' }, body: '{}', timeoutMs: 5 })
    })

    it('maps command errors to BackendError', async () => {
        const ipc = new MockIPC()
        const backend = new TauriBackend(ipc as any)
        ipc.handlers.http_request = () => { throw { kind: 'network', message: 'refused' } }
        await assert.rejects(backend.http.request({ url: 'https://h/' }), (e: any) => e instanceof BackendError && e.kind === 'network')
    })
})
