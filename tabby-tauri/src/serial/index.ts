/**
 * The part of Node `serialport` that `tabby-serial` uses, over `crates/tabby-serial`.
 *
 * `new SerialPort({ path, baudRate, dataBits, stopBits, parity, rtscts, xon, xoff, xany,
 * autoOpen })`, `open()`, `write()`, `close()`, `isOpen`, events `open`, `data`, `end`,
 * `error`, `close`, and `SerialPort.list()`. Output is delivered as `data` events (flowing
 * mode, buffered until the first `data` listener), not through `readable`/`read()`.
 */
import { EventEmitter } from '../io/events'
import { StreamHandle } from '../io/stream'
import { command, toBytes, toError, transport } from '../io/transport'

const SERIAL_PLUGIN = 'tabby-serial'

export interface SerialPortOpenOptions {
    path: string
    baudRate: number
    dataBits?: 5 | 6 | 7 | 8
    /** 1.5 is rejected by the backend. */
    stopBits?: 1 | 1.5 | 2
    /** `mark` and `space` are rejected by the backend. */
    parity?: 'none' | 'even' | 'odd' | 'mark' | 'space' | string
    rtscts?: boolean
    xon?: boolean
    xoff?: boolean
    xany?: boolean
    /** Defaults to true, as in Node `serialport`. */
    autoOpen?: boolean
}

/** Same field names as Node `serialport`'s `PortInfo`. */
export interface PortInfo {
    path: string
    manufacturer?: string
    serialNumber?: string
    product?: string
    vendorId?: string
    productId?: string
    portType: 'usb' | 'pci' | 'bluetooth' | 'unknown'
}

export class SerialPort extends EventEmitter {
    isOpen = false
    opening = false
    readonly path: string
    readonly baudRate: number

    private handle: StreamHandle | null = null
    private buffered: Uint8Array[] = []
    private closed = false

    constructor (private options: SerialPortOpenOptions, openCallback?: (error?: Error | null) => void) {
        super()
        this.path = options.path
        this.baudRate = options.baudRate
        if (options.autoOpen !== false) {
            queueMicrotask(() => this.open(openCallback))
        }
    }

    static list (): Promise<PortInfo[]> {
        return transport().invoke<PortInfo[]>(command(SERIAL_PLUGIN, 'serial_list')).catch(e => {
            throw toError(e)
        })
    }

    open (callback?: (error?: Error | null) => void): void {
        if (this.isOpen || this.opening) {
            const error = new Error('Port is already open')
            this.fail(error, callback)
            return
        }
        this.opening = true
        this.closed = false
        const handle = this.handle = new StreamHandle({
            data: bytes => {
                if (this.listenerCount('data')) {
                    this.emit('data', bytes)
                    handle.ack(bytes.byteLength)
                } else {
                    this.buffered.push(bytes)
                }
            },
            end: () => this.emit('end'),
            error: error => this.emit('error', error),
            closed: () => this.onClosed(),
        })
        const { path, baudRate, dataBits, stopBits, parity, rtscts, xon, xoff, xany } = this.options
        transport().invoke<{ id: number }>(command(SERIAL_PLUGIN, 'serial_open'), {
            path,
            baudRate,
            dataBits,
            stopBits,
            parity,
            rtscts,
            xon,
            xoff,
            xany,
            onData: handle.dataChannel,
            onEvent: handle.eventChannel,
        }).then(result => {
            handle.attach(result.id)
            this.opening = false
            this.isOpen = true
            callback?.(null)
            this.emit('open')
        }, e => {
            handle.fail()
            this.opening = false
            const error = toError(e)
            this.fail(error, callback)
        })
    }

    write (data: string | Uint8Array, callback?: (error?: Error | null) => void): boolean {
        if (!this.handle || this.closed) {
            const error = new Error('Port is not open')
            queueMicrotask(() => this.fail(error, callback))
            return false
        }
        this.handle.write(toBytes(data)).then(() => callback?.(null), error => {
            this.fail(error, callback)
        })
        return true
    }

    private fail (error: Error, callback?: (error?: Error | null) => void): void {
        if (callback) {
            callback(error)
        } else {
            this.emit('error', error)
        }
    }

    /** Changes settings of the open port; only `baudRate`, as in Node `serialport`. */
    update (options: { baudRate: number }, callback?: (error?: Error | null) => void): void {
        const id = this.handle?.id
        if (id === null || id === undefined || this.closed) {
            const error = new Error('Port is not open')
            queueMicrotask(() => this.fail(error, callback))
            return
        }
        transport().invoke(command(SERIAL_PLUGIN, 'serial_update'), { id, baudRate: options.baudRate }).then(() => {
            (this as { baudRate: number }).baudRate = options.baudRate
            callback?.(null)
        }, e => {
            const error = toError(e)
            this.fail(error, callback)
        })
    }

    close (callback?: (error?: Error | null) => void): void {
        if (!this.handle || this.closed) {
            const error = new Error('Port is not open')
            queueMicrotask(() => this.fail(error, callback))
            return
        }
        if (callback) {
            this.once('close', () => callback(null))
        }
        this.handle.close()
    }

    protected listenerAdded (event: string): void {
        if (event === 'data' && this.buffered.length) {
            queueMicrotask(() => {
                const pending = this.buffered
                this.buffered = []
                for (const bytes of pending) {
                    this.emit('data', bytes)
                    this.handle?.ack(bytes.byteLength)
                }
            })
        }
    }

    private onClosed (): void {
        this.closed = true
        this.isOpen = false
        this.emit('close')
    }
}
