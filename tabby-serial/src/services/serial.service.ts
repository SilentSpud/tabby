import { Injectable } from '@angular/core'
import { Backend } from 'tabby-core'
import { SerialPortInfo } from '../api'

@Injectable({ providedIn: 'root' })
export class SerialService {
    private constructor (
        private backend: Backend,
    ) { }

    async listPorts (): Promise<SerialPortInfo[]> {
        try {
            return (await this.backend.streams.listSerialPorts()).map(x => ({
                name: x.path,
                description: x.description ?? (`${x.manufacturer ?? ''} ${x.serialNumber ?? ''}`.trim() || undefined),
            }))
        } catch (err) {
            console.error('Failed to list serial ports', err)
            return []
        }
    }
}
