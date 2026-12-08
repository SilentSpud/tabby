import { Inject, Injectable } from '@angular/core'
import { AsyncSubject, Observable, ReplaySubject } from 'rxjs'
import {
    AppInfo, Backend, BackendError, BackendNotSupportedError, ConfigAPI, FsAPI, KeychainAPI, OSInfo, PluginsAPI, ProcessAPI,
    StreamEvent, StreamsAPI, SystemAPI, TcpConnectOptions, TcpConnection, asPlainBytes, toBytes,
} from 'tabby-core'

function notSupported (what: string): () => Promise<never> {
    return async () => {
        throw new BackendNotSupportedError(what)
    }
}

let nextSocketId = 1

/** A TCP connection proxied by the web connector (`createSocket`), see `SocketProxy` in web/polyfills.ts */
class ConnectorSocketStream implements TcpConnection {
    readonly id = nextSocketId++
    readonly output$: Observable<Uint8Array>
    readonly events$: Observable<StreamEvent>
    readonly closed$: Observable<void>
    private output = new ReplaySubject<Uint8Array>()
    private events = new ReplaySubject<StreamEvent>()
    private closed = new AsyncSubject<void>()
    private isClosed = false

    constructor (private socket: any) {
        this.output$ = this.output.asObservable()
        this.events$ = this.events.asObservable()
        this.closed$ = this.closed.asObservable()
        socket.data$.subscribe({
            next: data => this.output.next(asPlainBytes(toBytes(data))),
            complete: () => this.markClosed(),
        })
        socket.error$.subscribe(error => {
            this.events.next({ event: 'error', data: { message: error?.message ?? String(error) } })
            this.markClosed()
        })
    }

    async write (data: Uint8Array): Promise<void> {
        this.socket.write(data)
    }

    async resize (): Promise<void> { }

    ack (): void { }

    async close (): Promise<void> {
        this.socket.close()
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

/** Backend for the browser build: config and metadata come from the web connector, nothing native is available */
@Injectable()
export class WebBackend extends Backend {
    streams: StreamsAPI = {
        openPty: notSupported('Local terminals'),
        restorePty: async () => null,
        openTcp: (options: TcpConnectOptions) => this.openTcp(options),
        listenTcp: notSupported('Listening on TCP ports'),
        listSerialPorts: notSupported('Serial ports'),
        openSerial: notSupported('Serial ports'),
    }

    config: ConfigAPI = {
        path: notSupported('A config file path'),
        dir: notSupported('A config directory'),
        read: async () => this.connector.loadConfig(),
        write: async (content: string) => {
            await this.connector.saveConfig(content)
        },
    }

    keychain: KeychainAPI = {
        get: async () => null,
        set: async () => { },
        delete: async () => false,
    }

    system: SystemAPI = {
        osInfo: async (): Promise<OSInfo> => ({
            platform: 'web',
            arch: 'web',
            release: '1.0',
            version: navigator.userAgent,
            hostname: location.hostname,
            homedir: '/home',
        }),
        listFonts: async () => [],
        detectShells: async () => [],
        envVars: async () => ({}),
        appInfo: async (): Promise<AppInfo> => ({
            version: this.connector.getAppVersion(),
            portable: false,
            configDir: '',
            userPluginsDir: '',
        }),
    }

    fs: FsAPI = {
        stat: notSupported('The filesystem'),
        readDir: notSupported('The filesystem'),
        readFile: notSupported('The filesystem'),
        readTextFile: notSupported('The filesystem'),
        writeFile: notSupported('The filesystem'),
        mkdir: notSupported('The filesystem'),
        remove: notSupported('The filesystem'),
        exists: async () => false,
        tempDir: notSupported('The filesystem'),
    }

    process: ProcessAPI = {
        spawnDetached: notSupported('Starting processes'),
        openPath: notSupported('Opening files'),
        uacSpawn: notSupported('Starting processes'),
    }

    plugins: PluginsAPI = {
        listInstalled: async () => [],
        search: notSupported('Plugin search'),
        install: notSupported('Installing plugins'),
        uninstall: notSupported('Uninstalling plugins'),
    }

    constructor (
        // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
        @Inject('WEB_CONNECTOR') private connector: any,
    ) {
        super()
    }

    private openTcp (options: TcpConnectOptions): Promise<TcpConnection> {
        if ('path' in options || typeof this.connector.createSocket !== 'function') {
            return Promise.reject(new BackendNotSupportedError('This kind of connection'))
        }
        const socket = this.connector.createSocket()
        return new Promise((resolve, reject) => {
            const errorSubscription = socket.error$.subscribe(error => reject(new BackendError('io', error?.message ?? String(error))))
            socket.connect$.subscribe(() => {
                errorSubscription.unsubscribe()
                resolve(new ConnectorSocketStream(socket))
            })
            socket.connect(options.port, options.host)
        })
    }
}
