/**
 * Native backend API (see docs/migration/CONTRACTS.md, sections 2 and 3.1).
 *
 * Everything outside the platform adapters (`tabby-tauri`, `tabby-web`) talks to
 * the operating system only through this interface. The Tauri implementation maps every method
 * onto a `#[tauri::command]` of the same group; the command names are given next to each method.
 */
import { Observable } from 'rxjs'

/** Errors returned by backend commands: `{ kind, message }` on the Rust side */
export class BackendError extends Error {
    constructor (public kind: string, message: string) {
        super(message)
        this.name = 'BackendError'
    }

    /** Wraps anything a backend call rejected with into a `BackendError` */
    static from (error: unknown): BackendError {
        if (error instanceof BackendError) {
            return error
        }
        if (error && typeof error === 'object' && 'message' in error) {
            const e = error as { kind?: unknown, message: unknown, code?: unknown }
            const kind = typeof e.kind === 'string' ? e.kind : typeof e.code === 'string' ? e.code : 'unknown'
            return new BackendError(kind, String(e.message))
        }
        return new BackendError('unknown', String(error))
    }
}

// ---------------------------------------------------------------------------------------------
// Streams (2.1)
// ---------------------------------------------------------------------------------------------

/** The process behind the stream exited. */
export interface StreamExitEvent { event: 'exit', data: { code?: number|null, signal?: string|null } }
/** The stream reported an error. */
export interface StreamErrorEvent { event: 'error', data: { message: string } }
/** The stream is closed; nothing follows it. */
export interface StreamClosedEvent { event: 'closed', data?: undefined }
/** The working directory reported for the stream changed. */
export interface StreamCwdEvent { event: 'cwd', data: { path: string } }
/** Kind-specific events not known to tabby-core */
export interface StreamCustomEvent { event: string, data?: any }

/** Anything emitted on `BackendStream.events$`, told apart by `event`. */
export type StreamEvent = StreamExitEvent | StreamErrorEvent | StreamClosedEvent | StreamCwdEvent | StreamCustomEvent

/** A byte stream held by the native side: a PTY, socket or serial port. */
export interface BackendStream {
    readonly id: number

    /** Output bytes. Call `ack(bytes)` once each chunk has been consumed */
    readonly output$: Observable<Uint8Array>

    /** `exit`, `error`, `closed` and kind-specific events. Completes after `closed` */
    readonly events$: Observable<StreamEvent>

    /** Fires once with the stream's `closed` event (or immediately if already closed) */
    readonly closed$: Observable<void>

    /** `stream_write` */
    write (data: Uint8Array): Promise<void>

    /** `stream_resize`; a no-op for streams without a size */
    resize (cols: number, rows: number): Promise<void>

    /** `stream_ack`: credit-based backpressure, see CONTRACTS 2.1 */
    ack (bytes: number): void

    /** `stream_close` */
    close (): Promise<void>

    /** `stream_kill`: for process-backed streams; closes other streams */
    kill (signal?: string): Promise<void>

    /**
     * `stream_hold`: output waits for the window taking the stream over (`stream_attach`
     * there). Resolves once everything sent before the hold has been delivered here.
     * Absent where streams can't change windows (Tabby Web)
     */
    hold? (): Promise<void>

    /** Takes a held stream back (the move failed) and receives what was held */
    resume? (): Promise<void>

    /** Stops delivering anything: the stream lives on in another window */
    release? (): void
}

/** The program to start in a new pseudo-terminal, and its initial size in character cells. */
export interface PtySpawnOptions {
    command: string
    args: string[]
    cwd?: string|null
    env: Record<string, string>
    cols: number
    rows: number
    /** Windows: use the downloaded ConPTY (`Backend.conpty`) when installed, else the system one */
    useConptyDll?: boolean
    /** Windows: run as administrator, after the UAC prompt */
    elevated?: boolean
}

/** A process running under a PTY's shell. */
export interface ChildProcessInfo {
    pid: number
    ppid: number
    command: string
    /** The remaining command-line arguments, where the backend can read them */
    arguments?: string[]
}

/** A `BackendStream` connected to a process on a pseudo-terminal. */
export interface PtyStream extends BackendStream {
    readonly pid: number

    /**
     * Windows: the ConPTY it was spawned on, which can be the system one despite `useConptyDll`.
     * Unknown for a restored terminal or an older backend.
     */
    readonly conpty?: 'bundled'|'system'

    /** Pass to `StreamsAPI.restorePty` to re-attach after a window reload */
    readonly restoreToken: string

    /** `pty_get_pid`: the PID of the shell (may change on Windows once ConPTY is connected) */
    getPid (): Promise<number>

    /** `pty_get_cwd` */
    getCwd (): Promise<string|null>

    /** `pty_has_children` */
    hasChildren (): Promise<boolean>

    /**
     * Direct child processes of the shell, where the backend can list them.
     * Backends that only know whether children exist return a single entry with an empty command.
     */
    getChildProcesses (): Promise<ChildProcessInfo[]>
}

/** Where `StreamsAPI.openTcp` connects: a host and port, or a local socket path. */
export type TcpConnectOptions = {
    host: string
    port: number
} | {
    /** Unix-domain socket (X11, QEMU) on Unix; named pipe under `\\.\pipe\` on Windows */
    path: string
}

/** Address for `StreamsAPI.listenTcp`. */
export interface TcpListenOptions {
    host: string
    port: number
    /** `socks5`: the backend runs a SOCKS5 server (no auth, CONNECT) and reports the requested target */
    protocol?: 'tcp'|'socks5'
}

/** A connected socket. */
export interface TcpConnection extends BackendStream {
    readonly remoteAddress?: string
    readonly remotePort?: number
}

/** Options for `StreamsAPI.openWebSocket`. */
export interface WebSocketConnectOptions {
    /** `ws://` or `wss://` */
    url: string
    protocols?: string[]
    /** Extra handshake headers, in order */
    headers?: [string, string][]
    /** Accept a `wss` certificate that doesn't verify (self-signed) */
    acceptInvalidCertificates?: boolean
    timeoutMs?: number
    /** Protocol-level pings while connected; 0 or absent sends none */
    pingIntervalMs?: number
}

/** How a {@link WebSocketConnection} ended: the peer's close frame, or `error` */
export interface WebSocketClose {
    code?: number
    reason?: string
    error?: string
}

/** A WebSocket's messages: text messages as strings, binary ones as bytes */
export interface WebSocketConnection {
    /** The subprotocol the server chose, `''` for none */
    readonly protocol: string
    /** Completes once the connection is gone */
    readonly message$: Observable<string|Uint8Array>
    /** Fires once, when the connection is gone */
    readonly closed$: Observable<WebSocketClose>
    /** A string goes as a text message, bytes as a binary one */
    send (data: string|Uint8Array): Promise<void>
    /** Starts closing; `closed$` emits when the connection is gone. */
    close (code?: number, reason?: string): Promise<void>
}

/**
 * An incoming connection on a {@link TcpListener}. It becomes a stream once accepted
 * (`tcp_accept({pendingId,onData,onEvent}) -> {id}`) or is dropped by `tcp_reject(pendingId)`.
 */
export interface PendingTcpConnection {
    readonly pendingId: number
    readonly remoteAddress: string
    readonly remotePort: number
    /** SOCKS5 listeners: the destination the client asked for */
    readonly targetAddress?: string
    readonly targetPort?: number
    /** Takes the connection and opens its stream. */
    accept (): Promise<TcpConnection>
    /** Drops the connection. */
    reject (): Promise<void>
}

/** A listening socket; connections arrive on `connection$` and wait to be accepted or rejected. */
export interface TcpListener {
    readonly listenerId: number
    /** Bound address (port is useful when listening on port 0) */
    readonly host: string
    readonly port: number
    readonly connection$: Observable<PendingTcpConnection>
    /** Listener errors; completes when the listener closes */
    readonly error$: Observable<string>
    /** `tcp_unlisten(listenerId)` */
    close (): Promise<void>
}

/** A serial port found on this machine. */
export interface SerialPortInfo {
    path: string
    manufacturer?: string|null
    serialNumber?: string|null
    vendorId?: string|null
    productId?: string|null
    description?: string|null
}

/** Parity bit of a serial line. */
export type SerialParity = 'none'|'even'|'odd'|'mark'|'space'

/** Line settings for `StreamsAPI.openSerial`; `xon`, `xoff` and `xany` control software flow control. */
export interface SerialOpenOptions {
    path: string
    baudRate: number
    dataBits: 5|6|7|8
    stopBits: 1|1.5|2
    parity: SerialParity|string
    rtscts: boolean
    xon: boolean
    xoff: boolean
    xany: boolean
}

/** Opens the byte streams behind terminal and connection tabs. */
export interface StreamsAPI {
    /** `pty_spawn({command,args,cwd,env,cols,rows,useConptyDll,elevated,onData,onEvent}) -> {id,pid,conpty?}` */
    openPty (options: PtySpawnOptions): Promise<PtyStream>

    /**
     * Re-attaches to a PTY that outlived its window (tab recovery after a reload).
     * Returns null when the PTY is gone or the backend can't re-attach.
     */
    restorePty (restoreToken: string): Promise<PtyStream|null>

    /** `tcp_connect({host,port,onData,onEvent}) -> {id}` */
    openTcp (options: TcpConnectOptions): Promise<TcpConnection>

    /** `tcp_listen({host,port,onConnection}) -> {listenerId}` */
    listenTcp (options: TcpListenOptions): Promise<TcpListener>

    /** `serial_list()` */
    listSerialPorts (): Promise<SerialPortInfo[]>

    /** `serial_open({...,onData,onEvent}) -> {id}` */
    openSerial (options: SerialOpenOptions): Promise<BackendStream>

    /**
     * `ws_connect({url,protocols,headers,...,onData,onEvent}) -> {id,protocol}`. Absent where the
     * page's own `WebSocket` is the only way out (Tabby Web), which can't send headers or pings
     */
    openWebSocket? (options: WebSocketConnectOptions): Promise<WebSocketConnection>
}

// ---------------------------------------------------------------------------------------------
// Config, keychain
// ---------------------------------------------------------------------------------------------

/** Raw access to the config file. */
export interface ConfigAPI {
    /** `config_path()`: full path of config.yaml */
    path (): Promise<string>
    /** `config_dir()` */
    dir (): Promise<string>
    /** `config_read()`: empty string if the file doesn't exist */
    read (): Promise<string>
    /** `config_read_electron()`: upstream Tabby's (Electron) config YAML, `null` if there is none; desktop only */
    readElectron? (): Promise<string|null>
    /** `config_write(content)`: atomic */
    write (content: string): Promise<void>
}

/** The OS credential store, keyed by service and account. */
export interface KeychainAPI {
    /** `keychain_get(service,account)` */
    get (service: string, account: string): Promise<string|null>
    /** `keychain_set(service,account,password)` */
    set (service: string, account: string, password: string): Promise<void>
    /** `keychain_delete(service,account)` */
    delete (service: string, account: string): Promise<boolean>
}

/** `windows-hello` or `touch-id`; see docs/biometric-vault-unlock.md */
export type VaultBiometricMethod = 'windows-hello'|'touch-id'

/** Whether biometric vault unlock is available and set up. */
export interface VaultBiometricStatus {
    /** `null` where the OS has no prompt-gated key store Tabby can use */
    method: VaultBiometricMethod|null
    enrolled: boolean
}

/**
 * Vault unlock with Windows Hello / Touch ID. The OS releases the passphrase to the native side only
 * after its prompt, and it stays there: this window gets decrypted contents or new ciphertext.
 * Stored vaults are passed as their JSON objects (format 2 only).
 */
export interface VaultBiometricAPI {
    /** `vault_biometric_status()`, never prompts */
    status (): Promise<VaultBiometricStatus>
    /** `vault_biometric_enroll(passphrase,vault)`: refuses a passphrase that doesn't open `vault` */
    enroll (passphrase: string, vault: object): Promise<void>
    /** `vault_biometric_unlock(vault,rememberFor)`: prompts and starts this window's session (minutes). Errors: `cancelled`, `stale` (enrolment deleted), `not_enrolled` */
    unlock (vault: object, rememberFor: number): Promise<void>
    /** `vault_biometric_disable()` */
    disable (): Promise<boolean>
    /** `vault_session_decrypt(vault)`: the vault's content; `locked` once the session ended */
    decrypt (vault: object): Promise<any>
    /** `vault_session_encrypt(content,previous)`: a format 2 vault */
    encrypt (content: object, previous: object|null): Promise<any>
    /** `vault_session_end()` */
    endSession (): Promise<void>
}

/** The newer ConPTY from Windows Terminal, downloaded on demand; see docs/conpty.md */
export interface ConptyStatus {
    /** Windows on x64 or arm64 */
    supported: boolean
    installed: boolean
    /** The pinned package version */
    version: string
    /** The per-user install directory, once installed */
    path: string|null
    /** Another version is downloaded: the user agreed to a download before */
    previous: boolean
    /** Bytes `install()` downloads */
    downloadSize: number
    /** The package URL (nuget.org) */
    source: string
}

/** Download progress in bytes. */
export interface ConptyProgress {
    received: number
    total: number
}

/** Manages the downloadable ConPTY build. */
export interface ConptyAPI {
    /** `conpty_status()`, no network; also drops other versions */
    status (): Promise<ConptyStatus>
    /** `conpty_install({onProgress})`: downloads and verifies the pinned package, unless already installed */
    install (onProgress?: (progress: ConptyProgress) => void): Promise<ConptyStatus>
    /** `conpty_remove()`: `pendingRestart` when files in use go on the next start */
    remove (): Promise<{ pendingRestart: boolean }>
}

// ---------------------------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------------------------

/** Operating system name in Rust's spelling, or `web`. */
export type OSPlatform = 'linux'|'macos'|'windows'|'web'|string

/** Facts about the host operating system. */
export interface OSInfo {
    /** `linux`, `macos`, `windows` (Rust naming) */
    platform: OSPlatform
    arch: string
    /** Kernel release, e.g. `10.0.22631` on Windows, `6.8.0-45-generic` on Linux */
    release: string
    version: string
    hostname: string
    homedir: string
}

/** Version and directories of the running app. */
export interface AppInfo {
    version: string
    portable: boolean
    configDir: string
    userPluginsDir: string
    /** Absolute path of the app executable */
    executable?: string
    /** Directory with bundled resources (`extras/` lives here) */
    resourcesDir?: string
    /** Directory for logs and caches (`userData` in Electron) */
    dataDir?: string
    dev?: boolean
}

/** A shell found by `shells_detect`. Same fields as tabby-local's `Shell`, icons are resolved in TS */
export interface DetectedShell {
    id: string
    name: string
    command: string
    args?: string[]
    env?: Record<string, string>
    cwd?: string
    fsBase?: string
    homeDirArgs?: string[]
    /** Icon key (e.g. `ubuntu`, `powershell`, `git-bash`); the frontend maps it to an SVG */
    icon?: string
    shellType?: 'unix'|'powershell'|'cmd'
    hidden?: boolean
}

/** Options for `SystemAPI.envVars`. */
export interface EnvVarsOptions {
    /** Windows: rebuild the block from the registry (like Windows Terminal) */
    refresh?: boolean
}

/** Information about the host system. */
export interface SystemAPI {
    /** `os_info()` */
    osInfo (): Promise<OSInfo>
    /** `fonts_list()`: monospace first */
    listFonts (): Promise<string[]>
    /** `shells_detect()` */
    detectShells (): Promise<DetectedShell[]>
    /** `env_vars()` */
    envVars (options?: EnvVarsOptions): Promise<Record<string, string>>
    /** `app_info()` */
    appInfo (): Promise<AppInfo>
}

// ---------------------------------------------------------------------------------------------
// Filesystem
// ---------------------------------------------------------------------------------------------

/** Metadata of a local file. */
export interface FileStat {
    isFile: boolean
    isDirectory: boolean
    isSymlink: boolean
    size: number
    /** Unix permission bits (0 where unknown) */
    mode: number
    /** Milliseconds since the epoch */
    mtime: number
}

/** One entry of a directory listing. */
export interface DirEntry {
    name: string
    isFile: boolean
    isDirectory: boolean
    isSymlink: boolean
}

/** Options for `FsAPI.readFile`. */
export interface ReadFileOptions {
    /** Read only part of the file */
    offset?: number
    length?: number
}

/** Options for `FsAPI.writeFile`. */
export interface WriteFileOptions {
    append?: boolean
    /** Unix permission bits for a newly created file */
    mode?: number
}

/** Options for `FsAPI.mkdir`. */
export interface MkdirOptions {
    recursive?: boolean
    /** Only the current user may use the directory (see `FsAPI.mkdir`) */
    private?: boolean
}

/** Access to the local filesystem. */
export interface FsAPI {
    /** `fs_stat` */
    stat (path: string): Promise<FileStat>
    /** `fs_read_dir` */
    readDir (path: string): Promise<DirEntry[]>
    /** `fs_read_file`: raw bytes */
    readFile (path: string, options?: ReadFileOptions): Promise<Uint8Array>
    /** `fs_read_file`, decoded as UTF-8 */
    readTextFile (path: string): Promise<string>
    /** `fs_write_file` */
    writeFile (path: string, data: Uint8Array|string, options?: WriteFileOptions): Promise<void>
    /**
     * `fs_mkdir`. `private`: for temporary copies of remote files under a shared temp directory;
     * the directory (and missing parents) gets mode 0700, and an existing one must be a real
     * directory owned by the current user, else this fails. Implies `recursive`.
     */
    mkdir (path: string, options?: MkdirOptions): Promise<void>
    /** `fs_remove` */
    remove (path: string, options?: { recursive?: boolean }): Promise<void>
    /** `fs_exists` */
    exists (path: string): Promise<boolean>
    /** `temp_dir()` */
    tempDir (): Promise<string>
}

// ---------------------------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------------------------

/** A program to start without keeping a connection to it. */
export interface SpawnDetachedOptions {
    command: string
    args?: string[]
    cwd?: string|null
}

/** Starts external programs. */
export interface ProcessAPI {
    /** `process_spawn_detached({command,args,cwd})` */
    spawnDetached (options: SpawnDetachedOptions): Promise<void>
    /** `open_path` */
    openPath (path: string): Promise<void>
    /**
     * `uac_spawn` (Windows): starts `command` elevated and detached, after the UAC prompt.
     * Elevated terminal tabs don't use this: they open a PTY with `elevated: true` instead
     * (see `UACService.patchSessionOptionsForUAC`).
     */
    uacSpawn (options: SpawnDetachedOptions): Promise<void>
}

// ---------------------------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------------------------

/** A plugin package present in the user's plugin directory. */
export interface InstalledPluginInfo {
    name: string
    version: string
    description?: string
    path?: string
    author?: string
    homepage?: string
    [key: string]: any
}

/** A plugin package found in the registry. */
export interface PluginSearchResult {
    name: string
    version: string
    description?: string
    author?: string
    homepage?: string
    [key: string]: any
}

/** Lists, searches, installs and removes third-party plugins. */
export interface PluginsAPI {
    /** `plugins_list_installed()` */
    listInstalled (): Promise<InstalledPluginInfo[]>
    /** `plugins_search(query)` */
    search (query: string): Promise<PluginSearchResult[]>
    /** `plugin_install(name,version)` */
    install (name: string, version: string): Promise<void>
    /** `plugin_uninstall(name)` */
    uninstall (name: string): Promise<void>
}

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

/** A request for `HttpAPI.request`. */
export interface HttpRequestOptions {
    /** Default `GET` */
    method?: string
    url: string
    headers?: Record<string, string>
    /** Text body (callers send JSON) */
    body?: string
    /** Default 30 s */
    timeoutMs?: number
}

/** The complete response to an `HttpAPI.request`. */
export interface HttpResponse {
    status: number
    statusText: string
    /** Lower-case header names */
    headers: Record<string, string>
    /** The body decoded as UTF-8 */
    body: string
}

/** HTTP requests made on the app's behalf. */
export interface HttpAPI {
    /**
     * `http_request({method,url,headers,body,timeoutMs})`: an HTTP(S) request that is not subject to the
     * web view's CORS rules where the backend can avoid them (Tauri sends it from Rust). Error statuses
     * resolve; network failures reject with a `BackendError` (`network`, `timeout`, `invalidArgument`).
     */
    request (options: HttpRequestOptions): Promise<HttpResponse>
}

/** `HttpAPI` on the browser's `fetch`, so CORS applies. The default for backends without a native path. */
export const fetchHttpAPI: HttpAPI = {
    async request (options: HttpRequestOptions): Promise<HttpResponse> {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30000)
        try {
            const response = await fetch(options.url, {
                method: options.method ?? 'GET',
                headers: options.headers,
                body: options.body,
                signal: controller.signal,
            })
            const headers: Record<string, string> = {}
            response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value })
            return { status: response.status, statusText: response.statusText, headers, body: await response.text() }
        } catch (error) {
            throw new BackendError(controller.signal.aborted ? 'timeout' : 'network', String((error as Error | undefined)?.message ?? error))
        } finally {
            clearTimeout(timer)
        }
    },
}

/**
 * The native backend. Provided by the platform adapter plugin
 * (`tabby-tauri`, `tabby-web`).
 */
export abstract class Backend {
    abstract streams: StreamsAPI
    abstract config: ConfigAPI
    abstract keychain: KeychainAPI
    abstract system: SystemAPI
    abstract fs: FsAPI
    abstract process: ProcessAPI
    abstract plugins: PluginsAPI
    /** Defaults to `fetch`; native backends override it to avoid CORS */
    http: HttpAPI = fetchHttpAPI
    /** Only where the OS can gate a key behind a biometric prompt (the desktop app) */
    vaultBiometric?: VaultBiometricAPI
    /** Only in the desktop app; its commands fail outside Windows */
    conpty?: ConptyAPI
}

/** Thrown by backends for capabilities they don't have (e.g. serial ports in the browser) */
export class BackendNotSupportedError extends BackendError {
    constructor (what: string) {
        super('not_supported', `${what} is not supported by this backend`)
    }
}
