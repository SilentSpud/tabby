import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { MockBackend } from './mockBackend'
import { setTransport } from '../src/io/transport'
import { SerialPort } from '../src/serial'

afterEach(() => setTransport(null))

test('list ports', async () => {
    setTransport(new MockBackend())
    const ports = await SerialPort.list()
    assert.deepEqual(ports.map(p => p.path), ['/dev/ttyMOCK0'])
})

test('open, write, receive, close', async () => {
    const backend = new MockBackend()
    setTransport(backend)
    const port = new SerialPort({
        path: '/dev/ttyMOCK0',
        autoOpen: false,
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        rtscts: false,
        xon: true,
        xoff: true,
        xany: false,
    })
    await new Promise<void>((resolve, reject) => {
        port.on('open', resolve)
        port.on('error', reject)
        port.open()
    })
    assert.equal(port.isOpen, true)
    const open = backend.calls.find(c => c.cmd === 'plugin:tabby-serial|serial_open')!
    assert.equal(open.args.baudRate, 115200)
    assert.equal(open.args.xon, true)
    assert.equal(open.args.parity, 'none')

    const received: number[] = []
    port.on('data', (d: Uint8Array) => received.push(...d))
    port.write('at\r\n')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(String.fromCharCode(...received), 'AT\r\n')

    await new Promise<void>((resolve, reject) => port.update({ baudRate: 9600 }, e => e ? reject(e) : resolve()))
    assert.equal(port.baudRate, 9600)
    const update = backend.calls.find(c => c.cmd === 'plugin:tabby-serial|serial_update')!
    assert.equal(update.args.baudRate, 9600)

    await new Promise<void>((resolve, reject) => port.close(e => e ? reject(e) : resolve()))
    assert.equal(port.isOpen, false)
    const updateError = await new Promise<Error | null | undefined>(resolve => port.update({ baudRate: 1200 }, resolve))
    assert.ok(updateError)
})

test('data before the first listener is kept', async () => {
    setTransport(new MockBackend())
    const port = new SerialPort({ path: '/dev/ttyMOCK0', baudRate: 9600 })
    await new Promise(r => port.once('open', r))
    port.write('x')
    await new Promise(r => setTimeout(r, 20))
    const data = await new Promise<Uint8Array>(resolve => port.once('data', resolve))
    assert.equal(String.fromCharCode(...data), 'X')
    port.close()
})

test('open errors reach the callback or the error event', async () => {
    setTransport(new MockBackend())
    const error = await new Promise<Error | null | undefined>(resolve => new SerialPort({ path: '/dev/nope', baudRate: 9600 }, resolve))
    assert.equal((error as { kind?: string }).kind, 'noDevice')
    const port = new SerialPort({ path: '/dev/ttyMOCK0', baudRate: 9600, stopBits: 1.5 })
    const unsupported = await new Promise<Error>(resolve => port.on('error', resolve))
    assert.equal((unsupported as unknown as { kind: string }).kind, 'unsupported')
    assert.equal(port.isOpen, false)
})
