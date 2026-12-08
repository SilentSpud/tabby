/**
 * `Backend` over Tauri commands and Channels (CONTRACTS 2 and 3.1).
 * Framework-free on purpose: the Angular module wires it up, tests construct it with a mock IPC.
 */
import { AsyncSubject, Observable, Subject } from 'rxjs'
import {
    AppInfo, Backend, BackendError, BackendStream, ChildProcessInfo, ConfigAPI, DetectedShell, DirEntry, EnvVarsOptions,
    FileStat, FsAPI, InstalledPluginInfo, KeychainAPI, OSInfo, PendingTcpConnection, PluginSearchResult, PluginsAPI,
    ProcessAPI, PtySpawnOptions, PtyStream, ReadFileOptions, SerialOpenOptions, SerialPortInfo, SpawnDetachedOptions,
    StreamEvent, StreamsAPI, SystemAPI, TcpConnectOptions, TcpConnection, TcpListenOptions, TcpListener, WriteFileOptions,
    bytesToString, stringToBytes,
} from 'tabby-core'
import { IPCChannel, TauriIPC } from './ipc'

/** Header carrying the stream id for raw-body `stream_write` calls */
export const STREAM_ID_HEADER = 'x-stream-id'
/** Headers for raw-body `fs_write_file` calls */
export const FS_PATH_HEADER = 'x-path'
export const FS_APPEND_HEADER = 'x-append'
export const FS_MODE_HEADER = 'x-mode'

/** Converts what a raw Channel/command delivers (ArrayBuffer, or JSON number[] as a fallback) to bytes */
export function toUint8Array (data: unknown): Uint8Array {
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data)
    }
    if (data instanceof Uint8Array) {
        return Object.getPrototypeOf(data) === Uint8Array.prototype ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (Array.isArray(data)) {
        return Uint8Array.from(data)
    }
    if (typeof data === 'string') {
        return stringToBytes(data)
    }
    throw new BackendError('invalid_data', `Unexpected binary payload: ${typeof data}`)
}

/** Invokes a command, converting rejections into `BackendError` */
export async function call<T> (ipc: TauriIPC, cmd: string, args?: Parameters<TauriIPC['invoke']>[1], options?: Parameters<TauriIPC['invoke']>[2]): Promise<T> {
    try {
        return await ipc.invoke<T>(cmd, args, options)
    } catch (error) {
        throw BackendError.from(error)
    }
}

/**
 * A stream whose output arrives on a Tauri Channel.
 *
 * Messages can arrive before the opening command resolves and before anyone subscribes, so
 * output and events are buffered until the first subscriber of each. Acknowledgements are
 * coalesced per microtask and held back until the stream id is known.
 */
export class TauriStream implements BackendStream {
    id = -1

    readonly output$: Observable<Uint8Array>
    readonly events$: Observable<StreamEvent>
    readonly closed$: Observable<void>

    readonly dataChannel: IPCChannel<unknown>
    readonly eventChannel: IPCChannel<StreamEvent>

    private output = new Subject<Uint8Array>()
    private events = new Subject<StreamEvent>()
    private closed = new AsyncSubject<void>()
    private pendingOutput: Uint8Array[]|null = []
    private pendingEvents: StreamEvent[]|null = []
    private isClosed = false
    private unackedBytes = 0
    private ackScheduled = false

    constructor (protected ipc: TauriIPC) {
        this.dataChannel = new ipc.Channel<unknown>(message => this.onData(message))
        this.eventChannel = new ipc.Channel<StreamEvent>(message => this.onEvent(message))

        this.output$ = new Observable<Uint8Array>(subscriber => {
            const subscription = this.output.subscribe(subscriber)
            const pending = this.pendingOutput
            this.pendingOutput = null
            for (const chunk of pending ?? []) {
                subscriber.next(chunk)
            }
            if (this.isClosed && pending) {
                subscriber.complete()
            }
            return subscription
        })
        this.events$ = new Observable<StreamEvent>(subscriber => {
            const subscription = this.events.subscribe(subscriber)
            const pending = this.pendingEvents
            this.pendingEvents = null
            for (const event of pending ?? []) {
                subscriber.next(event)
            }
            if (this.isClosed && pending) {
                subscriber.complete()
            }
            return subscription
        })
        this.closed$ = this.closed.asObservable()
    }

    /** Called by the opener once the command returned the id */
    setId (id: number): void {
        this.id = id
        this.scheduleAck()
    }

    async write (data: Uint8Array): Promise<void> {
        if (this.isClosed) {
            return
        }
        await call(this.ipc, 'stream_write', toUint8Array(data), { headers: { [STREAM_ID_HEADER]: String(this.id) } })
    }

    async resize (cols: number, rows: number): Promise<void> {
        if (this.isClosed) {
            return
        }
        await call(this.ipc, 'stream_resize', { id: this.id, cols, rows })
    }

    ack (bytes: number): void {
        if (this.isClosed || bytes <= 0) {
            return
        }
        this.unackedBytes += bytes
        this.scheduleAck()
    }

    async close (): Promise<void> {
        if (this.isClosed) {
            return
        }
        await call(this.ipc, 'stream_close', { id: this.id })
    }

    async kill (signal?: string): Promise<void> {
        if (this.isClosed) {
            return
        }
        await call(this.ipc, 'stream_kill', { id: this.id, signal: signal ?? null })
    }

    private scheduleAck () {
        if (this.ackScheduled || this.id < 0 || !this.unackedBytes) {
            return
        }
        this.ackScheduled = true
        queueMicrotask(() => {
            this.ackScheduled = false
            const bytes = this.unackedBytes
            this.unackedBytes = 0
            if (!bytes || this.isClosed) {
                return
            }
            call(this.ipc, 'stream_ack', { id: this.id, bytes }).catch(error => {
                console.warn(`stream_ack(${this.id}) failed:`, error)
            })
        })
    }

    private onData (message: unknown) {
        const data = toUint8Array(message)
        if (!data.length) {
            return
        }
        if (this.pendingOutput) {
            this.pendingOutput.push(data)
        } else {
            this.output.next(data)
        }
    }

    private onEvent (event: StreamEvent) {
        if (this.pendingEvents) {
            this.pendingEvents.push(event)
        } else {
            this.events.next(event)
        }
        if (event.event === 'closed') {
            this.markClosed()
        }
    }

    private markClosed () {
        if (this.isClosed) {
            return
        }
        this.isClosed = true
        // Subscribers that join later get the buffered data, then completion
        if (!this.pendingOutput) {
            this.output.complete()
        }
        if (!this.pendingEvents) {
            this.events.complete()
        }
        this.closed.next()
        this.closed.complete()
    }
}

type ChildProcessesReply = boolean|ChildProcessInfo[]|{ command?: string, pid?: number, ppid?: number }[]

export class TauriPtyStream extends TauriStream implements PtyStream {
    pid = 0

    get restoreToken (): string {
        return String(this.id)
    }

    async getPid (): Promise<number> {
        const pid = await call<number|null>(this.ipc, 'pty_get_pid', { id: this.id })
        if (pid) {
            this.pid = pid
        }
        return pid ?? this.pid
    }

    async getCwd (): Promise<string|null> {
        return call<string|null>(this.ipc, 'pty_get_cwd', { id: this.id })
    }

    async hasChildren (): Promise<boolean> {
        return (await this.getChildProcesses()).length > 0
    }

    /**
     * `pty_has_children` answers with a boolean; a backend may also return the list of child
     * processes (`{pid,ppid,command}[]`), which gives the "still running" prompt a name to show.
     */
    async getChildProcesses (): Promise<ChildProcessInfo[]> {
        const reply = await call<ChildProcessesReply>(this.ipc, 'pty_has_children', { id: this.id })
        if (Array.isArray(reply)) {
            return reply.map(p => ({ pid: p.pid ?? 0, ppid: p.ppid ?? this.pid, command: p.command ?? '' }))
        }
        return reply ? [{ pid: 0, ppid: this.pid, command: '' }] : []
    }
}

class TauriTcpConnection extends TauriStream implements TcpConnection {
    remoteAddress?: string
    remotePort?: number
}

interface ListenerEvent {
    event: 'connection'|'error'|'closed'|string
    data?: any
}

class TauriTcpListener implements TcpListener {
    listenerId = -1
    host = ''
    port = 0
    readonly connection$: Observable<PendingTcpConnection>
    readonly error$: Observable<string>
    readonly channel: IPCChannel<ListenerEvent>

    private connections = new Subject<PendingTcpConnection>()
    private errors = new Subject<string>()
    private pendingConnections: PendingTcpConnection[]|null = []

    constructor (private ipc: TauriIPC) {
        this.channel = new ipc.Channel<ListenerEvent>(event => this.onEvent(event))
        this.connection$ = new Observable<PendingTcpConnection>(subscriber => {
            const subscription = this.connections.subscribe(subscriber)
            const pending = this.pendingConnections
            this.pendingConnections = null
            for (const c of pending ?? []) {
                subscriber.next(c)
            }
            return subscription
        })
        this.error$ = this.errors.asObservable()
    }

    async close (): Promise<void> {
        await call(this.ipc, 'tcp_unlisten', { listenerId: this.listenerId })
        this.finish()
    }

    private onEvent (event: ListenerEvent) {
        if (event.event === 'connection') {
            const info = event.data as { pendingId: number, remoteAddress: string, remotePort: number, targetAddress?: string, targetPort?: number }
            const ipc = this.ipc
            const pending: PendingTcpConnection = {
                ...info,
                async accept () {
                    const stream = new TauriTcpConnection(ipc)
                    stream.remoteAddress = info.remoteAddress
                    stream.remotePort = info.remotePort
                    const result = await call<{ id: number }>(ipc, 'tcp_accept', {
                        pendingId: info.pendingId,
                        onData: stream.dataChannel,
                        onEvent: stream.eventChannel,
                    })
                    stream.setId(result.id)
                    return stream
                },
                async reject () {
                    await call(ipc, 'tcp_reject', { pendingId: info.pendingId })
                },
            }
            if (this.pendingConnections) {
                this.pendingConnections.push(pending)
            } else {
                this.connections.next(pending)
            }
        } else if (event.event === 'error') {
            this.errors.next(String(event.data?.message ?? event.data))
        } else if (event.event === 'closed') {
            this.finish()
        }
    }

    private finish () {
        this.connections.complete()
        this.errors.complete()
    }
}

class TauriStreamsAPI implements StreamsAPI {
    constructor (private ipc: TauriIPC) { }

    async openPty (options: PtySpawnOptions): Promise<PtyStream> {
        const stream = new TauriPtyStream(this.ipc)
        const result = await call<{ id: number, pid: number }>(this.ipc, 'pty_spawn', {
            command: options.command,
            args: options.args,
            cwd: options.cwd ?? null,
            env: options.env,
            cols: options.cols,
            rows: options.rows,
            useConptyDll: options.useConptyDll ?? false,
            onData: stream.dataChannel,
            onEvent: stream.eventChannel,
        })
        stream.pid = result.pid
        stream.setId(result.id)
        return stream
    }

    async restorePty (restoreToken: string): Promise<PtyStream|null> {
        const numericId = /^\d+$/.test(restoreToken) ? parseInt(restoreToken) : NaN
        if (isNaN(numericId)) {
            return null
        }
        try {
            if (!await call<boolean>(this.ipc, 'stream_exists', { id: numericId })) {
                return null
            }
            const stream = new TauriPtyStream(this.ipc)
            await call(this.ipc, 'stream_attach', { id: numericId, onData: stream.dataChannel, onEvent: stream.eventChannel })
            stream.setId(numericId)
            await stream.getPid().catch(() => null)
            return stream
        } catch (error) {
            console.warn('Could not re-attach to PTY', restoreToken, error)
            return null
        }
    }

    async openTcp (options: TcpConnectOptions): Promise<TcpConnection> {
        const stream = new TauriTcpConnection(this.ipc)
        const result = await call<{ id: number, remoteAddress?: string, remotePort?: number }>(this.ipc, 'tcp_connect', {
            ...options,
            onData: stream.dataChannel,
            onEvent: stream.eventChannel,
        })
        stream.remoteAddress = result.remoteAddress
        stream.remotePort = result.remotePort
        stream.setId(result.id)
        return stream
    }

    async listenTcp (options: TcpListenOptions): Promise<TcpListener> {
        const listener = new TauriTcpListener(this.ipc)
        const result = await call<{ listenerId: number, host?: string, port?: number }>(this.ipc, 'tcp_listen', {
            host: options.host,
            port: options.port,
            protocol: options.protocol ?? 'tcp',
            onConnection: listener.channel,
        })
        listener.listenerId = result.listenerId
        listener.host = result.host ?? options.host
        listener.port = result.port ?? options.port
        return listener
    }

    async listSerialPorts (): Promise<SerialPortInfo[]> {
        return call<SerialPortInfo[]>(this.ipc, 'serial_list')
    }

    async openSerial (options: SerialOpenOptions): Promise<BackendStream> {
        const stream = new TauriStream(this.ipc)
        const result = await call<{ id: number }>(this.ipc, 'serial_open', {
            ...options,
            onData: stream.dataChannel,
            onEvent: stream.eventChannel,
        })
        stream.setId(result.id)
        return stream
    }
}

class TauriConfigAPI implements ConfigAPI {
    constructor (private ipc: TauriIPC) { }

    path (): Promise<string> { return call(this.ipc, 'config_path') }
    dir (): Promise<string> { return call(this.ipc, 'config_dir') }
    async read (): Promise<string> { return await call<string|null>(this.ipc, 'config_read') ?? '' }
    async write (content: string): Promise<void> { await call(this.ipc, 'config_write', { content }) }
}

class TauriKeychainAPI implements KeychainAPI {
    constructor (private ipc: TauriIPC) { }

    get (service: string, account: string): Promise<string|null> {
        return call(this.ipc, 'keychain_get', { service, account })
    }

    async set (service: string, account: string, password: string): Promise<void> {
        await call(this.ipc, 'keychain_set', { service, account, password })
    }

    async delete (service: string, account: string): Promise<boolean> {
        return !!await call<boolean|null>(this.ipc, 'keychain_delete', { service, account })
    }
}

class TauriSystemAPI implements SystemAPI {
    private osInfoCache: Promise<OSInfo>|null = null
    private appInfoCache: Promise<AppInfo>|null = null

    constructor (private ipc: TauriIPC) { }

    osInfo (): Promise<OSInfo> {
        this.osInfoCache ??= call<OSInfo>(this.ipc, 'os_info').catch(error => {
            this.osInfoCache = null
            throw error
        })
        return this.osInfoCache
    }

    listFonts (): Promise<string[]> { return call(this.ipc, 'fonts_list') }
    detectShells (): Promise<DetectedShell[]> { return call(this.ipc, 'shells_detect') }

    envVars (options?: EnvVarsOptions): Promise<Record<string, string>> {
        return call(this.ipc, 'env_vars', { refresh: options?.refresh ?? false })
    }

    appInfo (): Promise<AppInfo> {
        this.appInfoCache ??= call<AppInfo>(this.ipc, 'app_info').catch(error => {
            this.appInfoCache = null
            throw error
        })
        return this.appInfoCache
    }
}

class TauriFsAPI implements FsAPI {
    constructor (private ipc: TauriIPC) { }

    stat (path: string): Promise<FileStat> { return call(this.ipc, 'fs_stat', { path }) }
    readDir (path: string): Promise<DirEntry[]> { return call(this.ipc, 'fs_read_dir', { path }) }

    async readFile (path: string, options?: ReadFileOptions): Promise<Uint8Array> {
        return toUint8Array(await call(this.ipc, 'fs_read_file', {
            path,
            offset: options?.offset ?? null,
            length: options?.length ?? null,
        }))
    }

    async readTextFile (path: string): Promise<string> {
        return bytesToString(await this.readFile(path))
    }

    /** Raw body with the path (URI-encoded) and flags in headers, like `stream_write` */
    async writeFile (path: string, data: Uint8Array|string, options?: WriteFileOptions): Promise<void> {
        const headers: Record<string, string> = { [FS_PATH_HEADER]: encodeURIComponent(path) }
        if (options?.append) {
            headers[FS_APPEND_HEADER] = '1'
        }
        if (options?.mode !== undefined) {
            // octal, as `fs_write_file` parses it
            headers[FS_MODE_HEADER] = options.mode.toString(8)
        }
        await call(this.ipc, 'fs_write_file', typeof data === 'string' ? stringToBytes(data) : toUint8Array(data), { headers })
    }

    async mkdir (path: string, options?: { recursive?: boolean }): Promise<void> {
        await call(this.ipc, 'fs_mkdir', { path, recursive: options?.recursive ?? false })
    }

    async remove (path: string, options?: { recursive?: boolean }): Promise<void> {
        await call(this.ipc, 'fs_remove', { path, recursive: options?.recursive ?? false })
    }

    async exists (path: string): Promise<boolean> {
        return !!await call<boolean>(this.ipc, 'fs_exists', { path })
    }

    tempDir (): Promise<string> { return call(this.ipc, 'temp_dir') }
}

class TauriProcessAPI implements ProcessAPI {
    constructor (private ipc: TauriIPC) { }

    async spawnDetached (options: SpawnDetachedOptions): Promise<void> {
        await call(this.ipc, 'process_spawn_detached', { command: options.command, args: options.args ?? [], cwd: options.cwd ?? null })
    }

    async openPath (path: string): Promise<void> {
        await call(this.ipc, 'open_path', { path })
    }

    async uacSpawn (options: SpawnDetachedOptions): Promise<void> {
        await call(this.ipc, 'uac_spawn', { command: options.command, args: options.args ?? [], cwd: options.cwd ?? null })
    }
}

class TauriPluginsAPI implements PluginsAPI {
    constructor (private ipc: TauriIPC) { }

    listInstalled (): Promise<InstalledPluginInfo[]> { return call(this.ipc, 'plugins_list_installed') }
    search (query: string): Promise<PluginSearchResult[]> { return call(this.ipc, 'plugins_search', { query }) }
    async install (name: string, version: string): Promise<void> { await call(this.ipc, 'plugin_install', { name, version }) }
    async uninstall (name: string): Promise<void> { await call(this.ipc, 'plugin_uninstall', { name }) }
}

export class TauriBackend extends Backend {
    streams: StreamsAPI
    config: ConfigAPI
    keychain: KeychainAPI
    system: SystemAPI
    fs: FsAPI
    process: ProcessAPI
    plugins: PluginsAPI

    constructor (readonly ipc: TauriIPC) {
        super()
        this.streams = new TauriStreamsAPI(ipc)
        this.config = new TauriConfigAPI(ipc)
        this.keychain = new TauriKeychainAPI(ipc)
        this.system = new TauriSystemAPI(ipc)
        this.fs = new TauriFsAPI(ipc)
        this.process = new TauriProcessAPI(ipc)
        this.plugins = new TauriPluginsAPI(ipc)
    }

    /** Invokes any command with `BackendError` mapping (for window_* / docking_* helpers) */
    invoke<T> (cmd: string, args?: Record<string, unknown>): Promise<T> {
        return call<T>(this.ipc, cmd, args)
    }
}
