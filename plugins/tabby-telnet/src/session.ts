import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import { Injector, Backend, HostAppService, LogService, Platform, TcpConnection, TcpConnectOptions, concatBytes, stringToBytes } from 'tabby-core'
import { BaseSession, ConnectableTerminalProfile, InputProcessingOptions, InputProcessor, LoginScriptsOptions, SessionMiddleware, StreamProcessingOptions, TerminalStreamProcessor } from 'tabby-terminal'
import { Subject, Observable, Subscription } from 'rxjs'


export interface TelnetProfile extends ConnectableTerminalProfile {
    options: TelnetProfileOptions
}

export type TelnetTransport = 'tcp' | 'pipe'

export interface TelnetProfileOptions extends StreamProcessingOptions, LoginScriptsOptions {
    host: string
    port: number | null
    /** `pipe` connects to {@link pipePath} instead of host:port (raw socket profiles, desktop only) */
    transport?: TelnetTransport
    /** Windows named pipe (`\\.\pipe\com1`) or Unix-domain socket (`/tmp/qemu-serial.sock`) */
    pipePath?: string | null
    input: InputProcessingOptions,
}

enum TelnetCommands {
    SUBOPTION_SEND = 1,
    SUBOPTION_END = 240,
    GA = 249,
    SUBOPTION = 250,
    WILL = 251,
    WONT = 252,
    DO = 253,
    DONT = 254,
    IAC = 255,
}

enum TelnetOptions {
    ECHO = 0x1,
    AUTH_OPTIONS = 0x25,
    SUPPRESS_GO_AHEAD = 0x03,
    TERMINAL_TYPE = 0x18,
    NEGO_WINDOW_SIZE = 0x1f,
    NEGO_TERMINAL_SPEED = 0x20,
    STATUS = 0x05,
    REMOTE_FLOW_CONTROL = 0x21,
    X_DISPLAY_LOCATION = 0x23,
    NEW_ENVIRON = 0x27,
}

class UnescapeFFMiddleware extends SessionMiddleware {
    feedFromSession (data: Uint8Array): void {
        while (data.includes(0xff)) {
            const pos = data.indexOf(0xff)

            this.outputToTerminal.next(data.subarray(0, pos))
            this.outputToTerminal.next(Uint8Array.of(0xff, 0xff))

            data = data.subarray(pos + 1)
        }

        this.outputToTerminal.next(data)
    }
}

/** What a telnet profile connects to, for the backend and for messages */
export function telnetTarget (options: TelnetProfileOptions): TcpConnectOptions {
    if (options.transport === 'pipe') {
        return { path: options.pipePath ?? '' }
    }
    return { host: options.host, port: options.port ?? 23 }
}

export function describeTelnetTarget (options: TelnetProfileOptions): string {
    const target = telnetTarget(options)
    return 'path' in target ? target.path : target.host
}

/** Where a pipe usually lives on this platform, as a placeholder */
export function examplePipePath (platform: Platform): string {
    return platform === Platform.Windows ? '\\\\.\\pipe\\com1' : '/tmp/serial.sock'
}

export class TelnetSession extends BaseSession {
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }

    private serviceMessage = new Subject<string>()
    private socket: TcpConnection|null = null
    private socketSubscriptions: Subscription[] = []
    private backend: Backend
    private hostApp: HostAppService
    private streamProcessor: TerminalStreamProcessor
    private telnetProtocol = false
    private remoteEcho = false
    /** Only a connection's first bytes can turn the telnet protocol on */
    private awaitingFirstData = true
    private lastWidth = 0
    private lastHeight = 0
    private requestedOptions = new Set<number>()

    constructor (
        injector: Injector,
        public profile: TelnetProfile,
    ) {
        super(injector.get(LogService).create(profile.options.transport === 'pipe'
            ? `telnet-pipe-${profile.options.pipePath}`
            : `telnet-${profile.options.host}-${profile.options.port}`))
        this.backend = injector.get(Backend)
        this.hostApp = injector.get(HostAppService)
        this.streamProcessor = new TerminalStreamProcessor(profile.options)
        this.middleware.push(this.streamProcessor)
        this.middleware.push(new InputProcessor(profile.options.input))
        this.setLoginScriptsOptions(profile.options)
    }

    async start (): Promise<void> {
        this.emitServiceMessage(`Connecting to ${describeTelnetTarget(this.profile.options)}`)

        let socket: TcpConnection
        try {
            // A profile synced from the desktop must not hand a local path to a web gateway
            if (this.profile.options.transport === 'pipe' && this.hostApp.platform === Platform.Web) {
                throw new Error('Pipes are not available in the browser')
            }
            this.awaitingFirstData = true
            socket = this.socket = await this.backend.streams.openTcp(telnetTarget(this.profile.options))
        } catch (err) {
            this.emitServiceMessage(colors.bgRed.black(' X ') + ` Socket error: ${err.message ?? err}`)
            this.destroy()
            throw err
        }

        this.socketSubscriptions.push(socket.output$.subscribe(data => {
            this.onData(data)
            this.ackOutput(socket, data.length)
        }))
        this.socketSubscriptions.push(socket.events$.subscribe(event => {
            if (event.event === 'error') {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Socket error: ${event.data?.message}`)
                this.destroy()
            } else if (event.event === 'closed' || event.event === 'end') {
                // `end`: the server half-closed; telnet has nothing left to say after that
                this.emitServiceMessage('Connection closed')
                this.destroy()
            }
        }))

        this.emitServiceMessage('Connected')
        this.open = true
        setTimeout(() => this.streamProcessor.start())
        this.loginScriptProcessor?.executeUnconditionalScripts()
    }

    requestOption (cmd: TelnetCommands, option: TelnetOptions): void {
        this.requestedOptions.add(option)
        this.emitTelnet(cmd, option)
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    onData (data: Uint8Array): void {
        const first = this.awaitingFirstData && data.length > 0
        if (first) {
            this.awaitingFirstData = false
        }
        // Later on, a chunk that starts with 0xFF is just binary output (a ZMODEM download)
        if (first && !this.telnetProtocol && data[0] === TelnetCommands.IAC) {
            this.telnetProtocol = true
            this.middleware.push(new UnescapeFFMiddleware())
            this.requestOption(TelnetCommands.DO, TelnetOptions.SUPPRESS_GO_AHEAD)
            this.emitTelnet(TelnetCommands.WILL, TelnetOptions.TERMINAL_TYPE)
            this.emitTelnet(TelnetCommands.WILL, TelnetOptions.NEGO_WINDOW_SIZE)
        }
        if (this.telnetProtocol) {
            data = this.processTelnetProtocol(data)
        }
        this.emitOutput(data)
    }

    emitTelnet (command: TelnetCommands, option: TelnetOptions): void {
        this.logger.debug('>', TelnetCommands[command], TelnetOptions[option] || option)
        this.socketWrite(Uint8Array.of(TelnetCommands.IAC, command, option))
    }

    emitTelnetSuboption (option: TelnetOptions, value: Uint8Array): void {
        this.logger.debug('>', 'SUBOPTION', TelnetOptions[option], value)
        this.socketWrite(Uint8Array.from([
            TelnetCommands.IAC,
            TelnetCommands.SUBOPTION,
            option,
            ...value,
            TelnetCommands.IAC,
            TelnetCommands.SUBOPTION_END,
        ]))
    }

    processTelnetProtocol (data: Uint8Array): Uint8Array {
        while (data.length) {
            if (data[0] === TelnetCommands.IAC) {
                const command = data[1]
                const commandName = TelnetCommands[command]
                const option = data[2]
                const optionName = TelnetOptions[option]

                if (command === TelnetCommands.IAC) {
                    data = data.subarray(1)
                    break
                }

                data = data.subarray(3)
                this.logger.debug('<', commandName || command, optionName || option)

                // Before the check below, which drops replies: servers turn echo on and off around password prompts
                if (command === TelnetCommands.WILL || command === TelnetCommands.WONT) {
                    const enabled = command === TelnetCommands.WILL
                    if (option === TelnetOptions.ECHO) {
                        this.remoteEcho = enabled
                        this.streamProcessor.setRemoteMode({ echo: enabled })
                    } else if (option === TelnetOptions.SUPPRESS_GO_AHEAD) {
                        this.streamProcessor.setRemoteMode({ character: enabled })
                    }
                }

                if (command === TelnetCommands.WILL || command === TelnetCommands.WONT || command === TelnetCommands.DONT) {
                    if (this.requestedOptions.has(option)) {
                        this.requestedOptions.delete(option)
                        continue
                    }
                }

                if (command === TelnetCommands.WILL) {
                    if ([
                        TelnetOptions.SUPPRESS_GO_AHEAD,
                        TelnetOptions.ECHO,
                    ].includes(option)) {
                        this.emitTelnet(TelnetCommands.DO, option)
                        if (option === TelnetOptions.ECHO && this.streamProcessor.forceEcho) {
                            this.streamProcessor.forceEcho = false
                            this.requestOption(TelnetCommands.WONT, option)
                        }
                    } else {
                        this.logger.debug('(!) Unhandled option')
                        this.emitTelnet(TelnetCommands.DONT, option)
                    }
                }
                if (command === TelnetCommands.DO) {
                    if (option === TelnetOptions.NEGO_WINDOW_SIZE) {
                        this.emitTelnet(TelnetCommands.WILL, option)
                        this.emitSize()
                    } else if (option === TelnetOptions.ECHO) {
                        if (this.remoteEcho) {
                            this.streamProcessor.forceEcho = false
                            this.emitTelnet(TelnetCommands.WONT, option)
                        } else {
                            this.streamProcessor.forceEcho = true
                            this.emitTelnet(TelnetCommands.WILL, option)
                        }
                    } else if (option === TelnetOptions.TERMINAL_TYPE) {
                        this.emitTelnet(TelnetCommands.WILL, option)
                    } else {
                        this.logger.debug('(!) Unhandled option')
                        this.emitTelnet(TelnetCommands.WONT, option)
                    }
                }
                if (command === TelnetCommands.DONT) {
                    if (option === TelnetOptions.ECHO) {
                        this.streamProcessor.forceEcho = false
                        this.emitTelnet(TelnetCommands.WONT, option)
                    } else {
                        this.logger.debug('(!) Unhandled option')
                        this.emitTelnet(TelnetCommands.WONT, option)
                    }
                }
                if (command === TelnetCommands.WONT) {
                    if (option === TelnetOptions.ECHO) {
                        this.emitTelnet(TelnetCommands.DONT, option)
                    } else {
                        this.logger.debug('(!) Unhandled option')
                        this.emitTelnet(TelnetCommands.DONT, option)
                    }
                }
                if (command === TelnetCommands.SUBOPTION) {
                    const endIndex = data.indexOf(TelnetCommands.IAC)
                    const optionValue = data.subarray(0, endIndex)
                    this.logger.debug('<', commandName || command, optionName || option, optionValue)

                    if (option === TelnetOptions.TERMINAL_TYPE && optionValue[0] === TelnetCommands.SUBOPTION_SEND) {
                        this.emitTelnetSuboption(option, concatBytes([Uint8Array.of(0), stringToBytes('XTERM-256COLOR')]))
                    }

                    data = data.subarray(endIndex + 2)
                }
            } else {
                return data
            }
        }
        return data
    }

    resize (w: number, h: number): void {
        if (w && h) {
            this.lastWidth = w
            this.lastHeight = h
        }
        if (this.lastWidth && this.lastHeight && this.telnetProtocol) {
            this.emitSize()
        }
    }

    private emitSize () {
        if (this.lastWidth && this.lastHeight) {
            this.emitTelnetSuboption(TelnetOptions.NEGO_WINDOW_SIZE, Uint8Array.from([
                this.lastWidth >> 8, this.lastWidth & 0xff,
                this.lastHeight >> 8, this.lastHeight & 0xff,
            ]))
        } else {
            this.emitTelnet(TelnetCommands.WONT, TelnetOptions.NEGO_WINDOW_SIZE)
        }
    }

    write (data: Uint8Array): void {
        this.socketWrite(data)
    }

    kill (_signal?: string): void {
        for (const s of this.socketSubscriptions) {
            s.unsubscribe()
        }
        this.socketSubscriptions = []
        this.socket?.close().catch(() => null)
        this.socket = null
    }

    private socketWrite (data: Uint8Array): void {
        this.socket?.write(data).catch(error => this.logger.warn('Write failed:', error))
    }

    async destroy (): Promise<void> {
        this.streamProcessor.close()
        this.serviceMessage.complete()
        this.kill()
        await super.destroy()
    }

    async getChildProcesses (): Promise<any[]> {
        return []
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill()
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }
}
