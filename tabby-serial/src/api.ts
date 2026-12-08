import stripAnsi from 'strip-ansi'
import { Backend, BackendStream, LogService, NotificationsService } from 'tabby-core'
import { Subject, Observable, Subscription } from 'rxjs'
import { Injector, NgZone } from '@angular/core'
import { BaseSession, ConnectableTerminalProfile, InputProcessingOptions, InputProcessor, LoginScriptsOptions, SessionMiddleware, StreamProcessingOptions, TerminalStreamProcessor, UTF8SplitterMiddleware } from 'tabby-terminal'
import { SerialService } from './services/serial.service'

export interface SerialProfile extends ConnectableTerminalProfile {
    options: SerialProfileOptions
}

export interface SerialProfileOptions extends StreamProcessingOptions, LoginScriptsOptions {
    port: string
    baudrate: number | null
    databits: 5 | 6 | 7 | 8
    stopbits: 1 | 1.5 | 2
    parity: string
    rtscts: boolean
    xon: boolean
    xoff: boolean
    xany: boolean
    slowSend: boolean
    input: InputProcessingOptions,
}

export const BAUD_RATES = [
    110, 150, 300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1500000,
]

export interface SerialPortInfo {
    name: string
    description?: string
}

class SlowFeedMiddleware extends SessionMiddleware {
    feedFromTerminal (data: Uint8Array): void {
        for (const byte of data) {
            this.outputToSession.next(Uint8Array.of(byte))
        }
    }
}

export class SerialSession extends BaseSession {
    serial: BackendStream|null = null

    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    private serviceMessage = new Subject<string>()
    private streamProcessor: TerminalStreamProcessor
    private zone: NgZone
    private notifications: NotificationsService
    private serialService: SerialService
    private backend: Backend
    private serialSubscriptions: Subscription[] = []

    constructor (injector: Injector, public profile: SerialProfile) {
        super(injector.get(LogService).create(`serial-${profile.options.port}`))
        this.serialService = injector.get(SerialService)
        this.backend = injector.get(Backend)

        this.zone = injector.get(NgZone)
        this.notifications = injector.get(NotificationsService)

        this.streamProcessor = new TerminalStreamProcessor(profile.options)
        this.middleware.push(this.streamProcessor)

        if (this.profile.options.slowSend) {
            this.middleware.unshift(new SlowFeedMiddleware())
        }

        this.middleware.push(new UTF8SplitterMiddleware())
        this.middleware.push(new InputProcessor(profile.options.input))

        this.setLoginScriptsOptions(profile.options)

        this.destroyed$.subscribe(() => this.detach())
    }

    async start (): Promise<void> {
        if (!this.profile.options.port) {
            const ports = await this.serialService.listPorts()
            if (!ports.length) {
                throw new Error('No serial ports found')
            }
            this.profile.options.port = ports[0].name
        }

        await this.openPort()

        this.open = true
        setTimeout(() => this.streamProcessor.start())

        this.loginScriptProcessor?.executeUnconditionalScripts()
    }

    /**
     * There is no command to reconfigure an open port, so a new baud rate reopens it.
     */
    async setBaudRate (rate: number): Promise<void> {
        this.profile.options.baudrate = rate
        if (!this.open || !this.serial) {
            return
        }
        const old = this.serial
        this.detach()
        await old.close().catch(() => null)
        try {
            await this.openPort()
        } catch (error) {
            this.notifications.error(error.message)
            this.destroy()
        }
    }

    write (data: Uint8Array): void {
        this.serial?.write(data).catch(error => {
            this.logger.warn('Write failed:', error)
        })
    }

    async destroy (): Promise<void> {
        this.serviceMessage.complete()
        await super.destroy()
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function, @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    resize (_, __) {
        this.streamProcessor.resize()
    }

    kill (_?: string): void {
        this.serial?.close().catch(() => null)
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    async getChildProcesses (): Promise<any[]> {
        return []
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill('TERM')
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }

    private async openPort (): Promise<void> {
        const serial = this.serial = await this.backend.streams.openSerial({
            path: this.profile.options.port,
            baudRate: parseInt(this.profile.options.baudrate as any),
            dataBits: this.profile.options.databits,
            stopBits: this.profile.options.stopbits,
            parity: this.profile.options.parity,
            rtscts: this.profile.options.rtscts,
            xon: this.profile.options.xon,
            xoff: this.profile.options.xoff,
            xany: this.profile.options.xany,
        })

        this.serialSubscriptions.push(serial.output$.subscribe(data => {
            this.emitOutput(data)
            serial.ack(data.length)
        }))

        this.serialSubscriptions.push(serial.events$.subscribe(event => {
            this.zone.run(() => {
                if (event.event === 'error') {
                    this.notifications.error(event.data?.message ?? 'Serial port error')
                    this.destroy()
                } else if (event.event === 'closed' || event.event === 'eof') {
                    this.emitServiceMessage('Port closed')
                    if (this.open) {
                        this.destroy()
                    }
                }
            })
        }))
    }

    private detach (): void {
        for (const s of this.serialSubscriptions) {
            s.unsubscribe()
        }
        this.serialSubscriptions = []
    }
}
