import { describe, expect, it, vi } from 'vitest'
import { lastValueFrom, toArray } from 'rxjs'
import type { PluginDefinition, SerialOpenOptions, StreamEvent } from 'tabby-core'
import { CHOOSE_PORT_PATH, WebBackend, webBuiltinPlugins, type WebSerial, type WebSerialPort } from './index'

class FakePort implements WebSerialPort {
    readable: ReadableStream<Uint8Array>|null = null
    writable: WritableStream<Uint8Array>|null = null
    opened: any = null
    closed = false
    written: number[][] = []
    private controller!: ReadableStreamDefaultController<Uint8Array>

    constructor (private info: ReturnType<WebSerialPort['getInfo']>) { }

    getInfo () {
        return this.info
    }

    async open (options: any) {
        this.opened = options
        this.readable = new ReadableStream({ start: c => { this.controller = c } })
        this.writable = new WritableStream({ write: chunk => { this.written.push([...chunk]) } })
    }

    async close () {
        this.closed = true
        this.readable = null
        this.writable = null
    }

    receive (...bytes: number[]) {
        this.controller.enqueue(new Uint8Array(bytes))
    }

    /** What the browser does when the device is unplugged */
    unplug () {
        const error = new Error('The device has been lost.')
        error.name = 'NetworkError'
        this.controller.error(error)
        this.readable = null
    }
}

function fakeSerial (ports: FakePort[], chosen?: FakePort) {
    return {
        getPorts: vi.fn(async () => ports),
        requestPort: vi.fn(async (_options?: any) => {
            if (!chosen) {
                const error = new Error('No port selected by the user.')
                error.name = 'NotFoundError'
                throw error
            }
            return chosen
        }),
    } satisfies WebSerial
}

function backendWith (serial: WebSerial|undefined): WebBackend {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { serial }))
    const backend = new WebBackend({ loadConfig: async () => '', saveConfig: async () => { }, getAppVersion: () => '1' })
    vi.unstubAllGlobals()
    return backend
}

const options = (path: string, extra: Partial<SerialOpenOptions> = {}): SerialOpenOptions => ({
    path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, xon: false, xoff: false, xany: false,
    ...extra,
})

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('Web Serial', () => {
    it('lists the chooser and the granted ports by USB id', async () => {
        const serial = fakeSerial([
            new FakePort({ usbVendorId: 0x2341, usbProductId: 0x43 }),
            new FakePort({ usbVendorId: 0x2341, usbProductId: 0x43 }),
            new FakePort({ bluetoothServiceClassId: 4353 }),
        ])
        const backend = backendWith(serial)
        backend.translate = key => `<${key}>`
        const ports = await backend.streams.listSerialPorts()
        expect(ports.map(p => p.path)).toEqual([CHOOSE_PORT_PATH, 'usb-2341:0043', 'usb-2341:0043#2', 'bluetooth-4353'])
        expect(ports[0].description).toBe('<Choose a device...>')
        expect(ports[1]).toMatchObject({ vendorId: '2341', productId: '0043' })
    })

    it('opens a granted port with the profile settings and streams both ways', async () => {
        const port = new FakePort({ usbVendorId: 1, usbProductId: 2 })
        const serial = fakeSerial([port])
        const stream = await backendWith(serial).streams.openSerial(options('usb-0001:0002', { parity: 'even', stopBits: 2, dataBits: 7, rtscts: true }))
        expect(serial.requestPort).not.toHaveBeenCalled()
        expect(port.opened).toMatchObject({ baudRate: 115200, dataBits: 7, stopBits: 2, parity: 'even', flowControl: 'hardware' })

        const output = lastValueFrom(stream.output$.pipe(toArray()))
        const events = lastValueFrom(stream.events$.pipe(toArray()))
        port.receive(1, 2)
        port.receive(3)
        await stream.write(new Uint8Array([9]))
        await stream.write(new Uint8Array([8, 7]))
        expect(port.written).toEqual([[9], [8, 7]])
        await tick()
        await stream.close()
        expect((await output).map(x => [...x])).toEqual([[1, 2], [3]])
        expect(await events).toEqual([{ event: 'closed' }])
        expect(port.closed).toBe(true)
        await expect(stream.write(new Uint8Array([1]))).rejects.toThrow()
    })

    it('asks the browser for a port when choosing or when the port is not granted', async () => {
        const port = new FakePort({ usbVendorId: 0x10c4, usbProductId: 0xea60 })
        const serial = fakeSerial([], port)
        const backend = backendWith(serial)
        await (await backend.streams.openSerial(options(CHOOSE_PORT_PATH))).close()
        expect(serial.requestPort).toHaveBeenLastCalledWith({})
        await (await backend.streams.openSerial(options('usb-10c4:ea60'))).close()
        expect(serial.requestPort).toHaveBeenLastCalledWith({ filters: [{ usbVendorId: 0x10c4, usbProductId: 0xea60 }] })
    })

    it('reports a cancelled chooser and settings the browser cannot do', async () => {
        const backend = backendWith(fakeSerial([]))
        await expect(backend.streams.openSerial(options(CHOOSE_PORT_PATH))).rejects.toMatchObject({ kind: 'cancelled', message: 'No serial device was chosen' })
        await expect(backend.streams.openSerial(options('x', { parity: 'mark' }))).rejects.toMatchObject({ kind: 'not_supported' })
        await expect(backend.streams.openSerial(options('x', { stopBits: 1.5 }))).rejects.toMatchObject({ kind: 'not_supported' })
        await expect(backend.streams.openSerial(options('x', { dataBits: 5 }))).rejects.toMatchObject({ kind: 'not_supported' })
        await expect(backend.streams.openSerial(options('x', { xon: true }))).rejects.toMatchObject({ kind: 'not_supported' })
    })

    it('ends the stream with an error when the device is unplugged', async () => {
        const port = new FakePort({ usbVendorId: 1, usbProductId: 2 })
        const stream = await backendWith(fakeSerial([port])).streams.openSerial(options('usb-0001:0002'))
        const events = lastValueFrom(stream.events$.pipe(toArray()))
        port.unplug()
        expect(await events).toEqual<StreamEvent[]>([
            { event: 'error', data: { message: 'The device has been lost.' } },
            { event: 'closed' },
        ])
    })

    it('fails with a clear message without Web Serial, and drops the serial plugin there', async () => {
        const backend = backendWith(undefined)
        await expect(backend.streams.listSerialPorts()).rejects.toMatchObject({ kind: 'not_supported', message: expect.stringContaining('Web Serial') })
        await expect(backend.streams.openSerial(options(CHOOSE_PORT_PATH))).rejects.toMatchObject({ kind: 'not_supported' })

        const plugins = [{ id: 'tabby-ssh' }, { id: 'tabby-serial' }] as PluginDefinition[]
        expect(webBuiltinPlugins(plugins, {} as Navigator).map(p => p.id)).toEqual(['tabby-ssh'])
        expect(webBuiltinPlugins(plugins, { serial: fakeSerial([]) } as any).map(p => p.id)).toEqual(['tabby-ssh', 'tabby-serial'])
    })
})
