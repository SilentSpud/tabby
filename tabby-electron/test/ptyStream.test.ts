import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ipcRenderer } from 'electron'
import { BackendError } from 'tabby-core'
import { restorePty, spawnPty } from '../src/pty'

const ipc = ipcRenderer as any

describe('ElectronPtyStream', () => {
    let spawnArgs: any[]

    beforeEach(() => {
        ipc.sent = []
        ipc.listeners.clear()
        ipc.syncHandlers = {
            'pty:spawn': (...args: any[]) => {
                spawnArgs = args
                return { id: 'uuid-1' }
            },
            'pty:get-pid': () => 4242,
            'pty:exists': (id: string) => id === 'uuid-1',
        }
    })

    it('spawns with the node-pty options and exposes the uuid as restoreToken', async () => {
        const stream = await spawnPty({ command: '/bin/sh', args: ['-l'], cwd: '/tmp', env: { A: '1' }, cols: 80, rows: 24, useConptyDll: true })
        assert.deepEqual(spawnArgs, ['/bin/sh', ['-l'], {
            name: 'xterm-256color', cols: 80, rows: 24, encoding: null, cwd: '/tmp', env: { A: '1' }, useConptyDll: true,
        }])
        assert.equal(stream.restoreToken, 'uuid-1')
        assert.equal(typeof stream.id, 'number')
        assert.equal(stream.pid, 4242)
    })

    it('throws BackendError when the main process reports an error', async () => {
        ipc.syncHandlers['pty:spawn'] = () => ({ error: 'ENOENT' })
        await assert.rejects(
            spawnPty({ command: 'nope', args: [], env: {}, cols: 80, rows: 24 }),
            (e: any) => e instanceof BackendError && e.kind === 'spawn_failed' && e.message === 'ENOENT',
        )
    })

    it('maps data, exit and close and stops listening afterwards', async () => {
        const stream = await spawnPty({ command: 'sh', args: [], env: {}, cols: 80, rows: 24 })
        const output: Uint8Array[] = []
        const events: any[] = []
        let closed = false
        stream.output$.subscribe(x => output.push(x))
        stream.events$.subscribe(x => events.push(x))
        stream.closed$.subscribe(() => closed = true)

        ipc.emit('pty:uuid-1:data', Buffer.from('hi'))
        ipc.emit('pty:uuid-1:exit', 3, undefined)
        ipc.emit('pty:uuid-1:close')
        ipc.emit('pty:uuid-1:data', Buffer.from('late'))

        assert.equal(output.length, 1)
        assert.equal(Object.getPrototypeOf(output[0]), Uint8Array.prototype)
        assert.deepEqual([...output[0]], [104, 105])
        assert.deepEqual(events, [{ event: 'exit', data: { code: 3, signal: null } }, { event: 'closed' }])
        assert.ok(closed)
        assert.equal(ipc.listeners.get('pty:uuid-1:data').size, 0)
    })

    it('sends write, resize, ack and kill over IPC', async () => {
        const stream = await spawnPty({ command: 'sh', args: [], env: {}, cols: 80, rows: 24 })
        ipc.sent = []
        await stream.write(new Uint8Array([1]))
        await stream.resize(100, 30)
        stream.ack(512)
        await stream.close()
        assert.deepEqual(ipc.sent, [
            ['pty:write', 'uuid-1', new Uint8Array([1])],
            ['pty:resize', 'uuid-1', 100, 30],
            ['pty:ack-data', 'uuid-1', 512],
            ['pty:kill', 'uuid-1', undefined],
        ])
    })

    it('restores only existing PTYs', async () => {
        assert.equal(await restorePty('missing'), null)
        const stream = await restorePty('uuid-1')
        assert.equal(stream?.restoreToken, 'uuid-1')
    })
})
