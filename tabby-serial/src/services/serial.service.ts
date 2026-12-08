import { Injectable } from '@angular/core'
import WSABinding from 'serialport-binding-webserialapi'
import { SerialPortStream } from '@serialport/stream'
import { HostAppService, Platform } from 'tabby-core'
import { SerialPort } from '../../../tabby-tauri/src/serial'
import { SerialPortInfo } from '../api'

export interface SerialConnectionOptions {
    path: string
    baudRate: number
    dataBits: 5 | 6 | 7 | 8
    stopBits: 1 | 1.5 | 2
    parity: string
    rtscts: boolean
    xon: boolean
    xoff: boolean
    xany: boolean
}

/** What `SerialSession` needs; met by the Tauri shim and by `SerialPortStream` (web). */
export interface SerialConnection {
    open: (callback?: (error?: Error | null) => void) => void
    write: (data: Uint8Array) => unknown
    close: (callback?: (error?: Error | null) => void) => void
    update: (options: { baudRate: number }, callback?: (error?: Error | null) => void) => void
    on: (event: 'open' | 'data' | 'end' | 'error' | 'close', listener: (...args: any[]) => void) => unknown
}

@Injectable({ providedIn: 'root' })
export class SerialService {
    private constructor (
        private hostApp: HostAppService,
    ) { }

    /** A closed connection; call `open()`. */
    createConnection (options: SerialConnectionOptions): SerialConnection {
        if (this.hostApp.platform === Platform.Web) {
            return new SerialPortStream({
                binding: WSABinding as any,
                autoOpen: false,
                ...options,
                parity: options.parity as any,
            }) as unknown as SerialConnection
        }
        return new SerialPort({ ...options, autoOpen: false })
    }

    async listPorts (): Promise<SerialPortInfo[]> {
        try {
            const ports = this.hostApp.platform === Platform.Web ? await WSABinding.list() : await SerialPort.list()
            return ports.map(x => ({
                name: x.path,
                description: `${x.manufacturer ?? ''} ${x.serialNumber ?? ''}`.trim() || undefined,
            }))
        } catch (err) {
            console.error('Failed to list serial ports', err)
            return []
        }
    }
}
