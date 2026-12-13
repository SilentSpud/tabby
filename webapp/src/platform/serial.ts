// Serial ports through the Web Serial API (Chromium only). Ports have no paths here, so a profile's port is
// an id built from the USB vendor/product ids; the browser remembers which devices the page may open.
import { AsyncSubject, Observable, ReplaySubject } from 'rxjs'
import { BackendError, _ } from 'tabby-core'
import type { BackendStream, SerialOpenOptions, SerialPortInfo, StreamEvent } from 'tabby-core'

/** The parts of `SerialPort` used here; lib.dom has no Web Serial types */
export interface WebSerialPort {
    readonly readable: ReadableStream<Uint8Array>|null
    readonly writable: WritableStream<Uint8Array>|null
    getInfo (): { usbVendorId?: number, usbProductId?: number, bluetoothServiceClassId?: number|string }
    open (options: {
        baudRate: number, dataBits?: number, stopBits?: number, parity?: string, bufferSize?: number, flowControl?: string,
    }): Promise<void>
    close (): Promise<void>
}

export interface WebSerial {
    getPorts (): Promise<WebSerialPort[]>
    requestPort (options?: { filters?: { usbVendorId?: number, usbProductId?: number }[] }): Promise<WebSerialPort>
}

export type Translate = (key: string, params?: Record<string, string|number>) => string

/** Opening this "port" shows the browser's device chooser */
export const CHOOSE_PORT_PATH = 'web-serial:choose'

export function webSerial (nav: Navigator = navigator): WebSerial|null {
    return (nav as Navigator & { serial?: WebSerial }).serial ?? null
}

function hex (value: number): string {
    return value.toString(16).padStart(4, '0')
}

function basePortId (port: WebSerialPort): string {
    const info = port.getInfo()
    if (info.usbVendorId !== undefined && info.usbProductId !== undefined) {
        return `usb-${hex(info.usbVendorId)}:${hex(info.usbProductId)}`
    }
    if (info.bluetoothServiceClassId !== undefined) {
        return `bluetooth-${info.bluetoothServiceClassId}`
    }
    return 'serial'
}

/** Ids stay stable while the same devices are granted; identical devices get `#2`, `#3`, ... */
function portIds (ports: WebSerialPort[]): string[] {
    const seen = new Map<string, number>()
    return ports.map(port => {
        const base = basePortId(port)
        const n = (seen.get(base) ?? 0) + 1
        seen.set(base, n)
        return n > 1 ? `${base}#${n}` : base
    })
}

function usbFilter (path: string): { usbVendorId: number, usbProductId: number }|null {
    const match = /^usb-([0-9a-f]{4}):([0-9a-f]{4})(#\d+)?$/.exec(path)
    return match ? { usbVendorId: parseInt(match[1], 16), usbProductId: parseInt(match[2], 16) } : null
}

function errorMessage (error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

export class WebSerialAPI {
    constructor (private serial: WebSerial|null, private t: () => Translate) { }

    private requireSerial (): WebSerial {
        if (!this.serial) {
            throw new BackendError('not_supported', this.t()(_('This browser has no Web Serial support: open serial ports in Chrome, Edge or Opera')))
        }
        return this.serial
    }

    async listPorts (): Promise<SerialPortInfo[]> {
        const ports = await this.requireSerial().getPorts()
        const ids = portIds(ports)
        return [
            { path: CHOOSE_PORT_PATH, description: this.t()(_('Choose a device...')) },
            ...ports.map((port, i) => {
                const info = port.getInfo()
                return {
                    path: ids[i],
                    vendorId: info.usbVendorId !== undefined ? hex(info.usbVendorId) : null,
                    productId: info.usbProductId !== undefined ? hex(info.usbProductId) : null,
                }
            }),
        ]
    }

    async open (options: SerialOpenOptions): Promise<BackendStream> {
        const serial = this.requireSerial()
        const t = this.t()
        const parity = options.parity || 'none'
        if (!['none', 'even', 'odd'].includes(parity)) {
            throw new BackendError('not_supported', t(_('The browser does not support {setting} for serial ports'), { setting: `parity ${parity}` }))
        }
        const stopBits = Number(options.stopBits ?? 1)
        if (stopBits !== 1 && stopBits !== 2) {
            throw new BackendError('not_supported', t(_('The browser does not support {setting} for serial ports'), { setting: `${stopBits} stop bits` }))
        }
        const dataBits = Number(options.dataBits ?? 8)
        if (dataBits !== 7 && dataBits !== 8) {
            throw new BackendError('not_supported', t(_('The browser does not support {setting} for serial ports'), { setting: `${dataBits} data bits` }))
        }
        if (options.xon || options.xoff || options.xany) {
            throw new BackendError('not_supported', t(_('The browser does not support {setting} for serial ports'), { setting: 'XON/XOFF' }))
        }

        const port = await this.findPort(serial, options.path)
        try {
            await port.open({
                baudRate: options.baudRate > 0 ? options.baudRate : 9600,
                dataBits,
                stopBits,
                parity,
                flowControl: options.rtscts ? 'hardware' : 'none',
                // The default 255 bytes overflows at high baud rates
                bufferSize: 16384,
            })
        } catch (error) {
            throw new BackendError('io', errorMessage(error))
        }
        return new WebSerialStream(port)
    }

    private async findPort (serial: WebSerial, path: string): Promise<WebSerialPort> {
        if (path && path !== CHOOSE_PORT_PATH) {
            const ports = await serial.getPorts()
            const index = portIds(ports).indexOf(path)
            if (index !== -1) {
                return ports[index]
            }
        }
        // Not granted (yet), e.g. a profile synced from another browser; needs the click that opened the tab
        const filter = usbFilter(path)
        try {
            return await serial.requestPort(filter ? { filters: [filter] } : {})
        } catch (error) {
            if (error instanceof Error && error.name === 'NotFoundError') {
                throw new BackendError('cancelled', this.t()(_('No serial device was chosen')))
            }
            throw new BackendError('io', errorMessage(error))
        }
    }
}

let nextSerialId = 1

export class WebSerialStream implements BackendStream {
    readonly id = nextSerialId++
    readonly output$: Observable<Uint8Array>
    readonly events$: Observable<StreamEvent>
    readonly closed$: Observable<void>
    private output = new ReplaySubject<Uint8Array>()
    private events = new ReplaySubject<StreamEvent>()
    private closed = new AsyncSubject<void>()
    private isClosed = false
    private closing = false
    private reader: ReadableStreamDefaultReader<Uint8Array>|null = null
    private reading: Promise<void>
    private writes = Promise.resolve()

    constructor (private port: WebSerialPort) {
        this.output$ = this.output.asObservable()
        this.events$ = this.events.asObservable()
        this.closed$ = this.closed.asObservable()
        this.reading = this.readLoop()
    }

    private async readLoop (): Promise<void> {
        // Framing, parity and overrun errors end one readable; the port then offers a new one
        while (!this.closing && this.port.readable) {
            const reader = this.reader = this.port.readable.getReader()
            try {
                for (;;) {
                    const { value, done } = await reader.read()
                    if (done) {
                        break
                    }
                    this.output.next(value)
                }
            } catch (error) {
                if (!this.closing && error instanceof Error && error.name === 'NetworkError') {
                    // The device was unplugged
                    this.events.next({ event: 'error', data: { message: error.message } })
                    break
                }
            } finally {
                reader.releaseLock()
                this.reader = null
            }
        }
        if (!this.closing) {
            await this.port.close().catch(() => null)
            this.markClosed()
        }
    }

    write (data: Uint8Array): Promise<void> {
        const write = this.writes.then(async () => {
            if (this.closing || this.isClosed || !this.port.writable) {
                throw new BackendError('io', 'The serial port is closed')
            }
            const writer = this.port.writable.getWriter()
            try {
                await writer.write(data)
            } finally {
                writer.releaseLock()
            }
        })
        this.writes = write.catch(() => undefined)
        return write
    }

    async resize (): Promise<void> { }

    ack (): void { }

    async close (): Promise<void> {
        if (this.closing || this.isClosed) {
            return
        }
        this.closing = true
        await this.reader?.cancel().catch(() => null)
        await this.reading
        await this.writes
        await this.port.close().catch(() => null)
        this.markClosed()
    }

    async kill (): Promise<void> {
        await this.close()
    }

    private markClosed () {
        if (this.isClosed) {
            return
        }
        this.isClosed = true
        this.events.next({ event: 'closed' })
        this.output.complete()
        this.events.complete()
        this.closed.next()
        this.closed.complete()
    }
}
