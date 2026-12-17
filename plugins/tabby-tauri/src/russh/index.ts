// Drop-in replacement for the npm `russh` package (Eugeny's napi binding), backed by the
// `tabby-ssh` Tauri plugin (crates/tabby-ssh). Class, method and type names match the npm
// API; additions are marked "Extra". See docs/migration/notes/rust-ssh.md.
import { Observable, map } from 'rxjs'
import { call, channel } from './backend'
import { Destructible } from './helpers'
import { Channel, NewChannel, NewSshChannel, SshChannel, adoptChannelStream } from './channel'
import type { BridgeTarget } from './channel'
import { SFTP } from './sftp'
import { ClientEventEnvelope, ClientEventInterface, ForwardEvent } from './events'
import { KeyPair, SshPublicKey } from './keys'
import { AgentConnectionSpec, refreshPageantRunning } from './agent'
import { SUPPORTED_ALGORITHMS } from './supportedAlgorithms'

export { setBackend } from './backend'
export type { Backend, InvokeOptions } from './backend'
export { Channel, NewChannel, NewSshChannel, SshChannel } from './channel'
export type { PTYSize, X11Options, BridgeTarget } from './channel'
export { SFTP, SFTPFile, SFTPFileType, OPEN_APPEND, OPEN_CREATE, OPEN_EXCLUSIVE, OPEN_READ, OPEN_TRUNCATE, OPEN_WRITE } from './sftp'
export type { SFTPMetadata, SFTPDirectoryEntry } from './sftp'
export { KeyPair, SshKeyPair, SshPublicKey, parsePublicKey } from './keys'
export { SSHAgentStream, isPageantRunning, refreshPageantRunning, listAgentIdentities } from './agent'
export type { AgentConnectionSpec, AgentIdentity } from './agent'
export type { ForwardEvent, ForwardConnectionEvent, ForwardErrorEvent } from './events'
export type { ExitStatus } from './stream'

/** npm russh's `HashAlgorithm` (a `const enum` there). */
export const HashAlgorithm = {
    Sha1: 0,
    Sha256: 1,
    Sha512: 2,
} as const
export type HashAlgorithm = typeof HashAlgorithm[keyof typeof HashAlgorithm]

export function getSupportedCiphers (): string[] {
    return [...SUPPORTED_ALGORITHMS.ciphers]
}
export function getSupportedKexAlgorithms (): string[] {
    return [...SUPPORTED_ALGORITHMS.kex]
}
export function getSupportedMACs (): string[] {
    return [...SUPPORTED_ALGORITHMS.macs]
}
export function getSupportedCompressionAlgorithms (): string[] {
    return [...SUPPORTED_ALGORITHMS.compression]
}
export function getSupportedKeyTypes (): string[] {
    return [...SUPPORTED_ALGORITHMS.keyTypes]
}

/** How to reach the server: a value object resolved by the plugin at connect time. */
export type TransportSpec =
    | { kind: 'socket', address: string }
    | { kind: 'command', command: string, args: string[] }
    | { kind: 'sshChannel', channel: number }
    | { kind: 'socksProxy', proxyHost: string, proxyPort: number, targetHost: string, targetPort: number, auth?: SocksProxyAuth }
    | { kind: 'httpProxy', proxyHost: string, proxyPort: number, targetHost: string, targetPort: number }

/** SOCKS5 username/password (RFC 1929) */
export interface SocksProxyAuth {
    username: string
    password: string
}

export class SshTransport {
    private constructor (readonly spec: TransportSpec) { }

    /** `host:port` (IPv6 as `[::1]:22`). */
    static async newSocket (address: string): Promise<SshTransport> {
        return new SshTransport({ kind: 'socket', address })
    }

    /** Proxy command; its stdin/stdout carry the SSH connection. */
    static async newCommand (command: string, args: string[]): Promise<SshTransport> {
        return new SshTransport({ kind: 'command', command, args })
    }

    /** Jump host: a direct-tcpip channel of another connection (`openTCPForwardChannel(...).take()`). */
    static async newSshChannel (channel: NewSshChannel): Promise<SshTransport> {
        return new SshTransport({ kind: 'sshChannel', channel: channel.id })
    }

    /** Fails with the error kind `proxyAuth` when the proxy wants credentials or rejects `auth` */
    static async newSocksProxy (proxyHost: string, proxyPort: number, targetHost: string, targetPort: number, auth?: SocksProxyAuth): Promise<SshTransport> {
        return new SshTransport({ kind: 'socksProxy', proxyHost, proxyPort, targetHost, targetPort, ...auth ? { auth } : {} })
    }

    static async newHttpProxy (proxyHost: string, proxyPort: number, targetHost: string, targetPort: number): Promise<SshTransport> {
        return new SshTransport({ kind: 'httpProxy', proxyHost, proxyPort, targetHost, targetPort })
    }
}

export class KeyboardInteractiveAuthenticationPrompt {
    constructor (public prompt: string, public echo: boolean) { }
}

export type KeyboardInteractiveAuthenticationState = {
    state: 'failure'
    remainingMethods: string[]
} | {
    state: 'infoRequest'
    name: string
    instructions: string
    prompts: () => KeyboardInteractiveAuthenticationPrompt[]
}

export interface AuthFailure {
    remainingMethods: string[]
}

interface SshAuthResult {
    success: boolean
    partialSuccess: boolean
    remainingMethods: string[]
}

interface RawKbdiState {
    state: 'success' | 'failure' | 'infoRequest'
    partialSuccess: boolean
    name?: string | null
    instructions?: string | null
    prompts: { prompt: string, echo: boolean }[]
    remainingMethods: string[]
}

function kbdiState (raw: RawKbdiState): KeyboardInteractiveAuthenticationState & { partialSuccess: boolean } {
    if (raw.state === 'infoRequest') {
        const prompts = raw.prompts.map(p => new KeyboardInteractiveAuthenticationPrompt(p.prompt, p.echo))
        return {
            state: 'infoRequest',
            partialSuccess: raw.partialSuccess,
            name: raw.name ?? '',
            instructions: raw.instructions ?? '',
            prompts: () => prompts,
        }
    }
    return { state: 'failure', partialSuccess: raw.partialSuccess, remainingMethods: raw.remainingMethods }
}

export interface Config {
    preferred?: {
        ciphers?: string[]
        kex?: string[]
        key?: string[]
        mac?: string[]
        compression?: string[]
    }
    connectionTimeoutSeconds?: number
    keepaliveIntervalSeconds?: number
    keepaliveCountMax?: number
}

/** The plugin's handle to a connection (npm russh's native `SshClient`). */
class SshClientHandle {
    /** Extra: the IP the client reached the server at, over a direct socket only */
    constructor (readonly clientId: number, readonly peerAddress: string|null = null) { }

    call<T = void> (command: string, args: Record<string, unknown> = {}): Promise<T> {
        return call<T>(command, { clientId: this.clientId, ...args })
    }
}

export class SSHClient extends Destructible {
    readonly disconnect$: Observable<void>
    readonly banner$: Observable<string>

    private constructor (private client: SshClientHandle, private events: ClientEventInterface) {
        super()
        this.disconnect$ = this.events.disconnect$.asObservable()
        this.banner$ = this.events.banner$.asObservable()
    }

    static async connect (transport: SshTransport, serverKeyCallback: (key: SshPublicKey) => Promise<boolean>, config?: Config): Promise<SSHClient> {
        const events: ClientEventInterface = new ClientEventInterface(
            serverKeyCallback,
            (requestId, payload) => call('ssh_reply', { clientId: events.clientId ?? 0, requestId, payload }),
        )
        const onEvent = events.channel = channel<ClientEventEnvelope>(envelope => {
            events.clientId ??= envelope.clientId
            events.handle(envelope)
        })
        const { clientId, peerAddress } = await call<{ clientId: number, peerAddress?: string|null }>('ssh_connect', {
            transport: transport.spec,
            config: {
                preferred: config?.preferred ?? null,
                connectionTimeoutSeconds: config?.connectionTimeoutSeconds ?? null,
                keepaliveIntervalSeconds: config?.keepaliveIntervalSeconds ?? null,
                keepaliveCountMax: config?.keepaliveCountMax ?? 3,
            },
            onEvent,
        })
        events.clientId = clientId
        return new SSHClient(new SshClientHandle(clientId, peerAddress ?? null), events)
    }

    protected destruct (): void {
        super.destruct()
    }

    private result (r: SshAuthResult): AuthenticatedSSHClient | AuthFailure {
        if (r.success) {
            return this.intoAuthenticated()
        }
        return r
    }

    async authenticateNone (username: string): Promise<AuthenticatedSSHClient | AuthFailure> {
        this.assertNotDestructed()
        return this.result(await this.client.call<SshAuthResult>('ssh_auth_none', { username }))
    }

    async authenticateWithPassword (username: string, password: string): Promise<AuthenticatedSSHClient | AuthFailure> {
        this.assertNotDestructed()
        return this.result(await this.client.call<SshAuthResult>('ssh_auth_password', { username, password }))
    }

    async authenticateWithKeyPair (username: string, keyPair: KeyPair, hashAlgorithm: 'sha1' | 'sha256' | 'sha512' | null): Promise<AuthenticatedSSHClient | AuthFailure> {
        this.assertNotDestructed()
        return this.result(await this.client.call<SshAuthResult>('ssh_auth_publickey', {
            username,
            keyId: keyPair['inner'].keyId,
            hashAlgorithm,
        }))
    }

    async startKeyboardInteractiveAuthentication (username: string): Promise<KeyboardInteractiveAuthenticationState> {
        this.assertNotDestructed()
        const state = await this.client.call<RawKbdiState>('ssh_auth_keyboard_interactive_start', { username })
        if (state.state === 'success') {
            // npm russh returned the raw state here; a server that accepts without prompts is
            // reported as an empty info request, so the caller's next `continue...` succeeds.
            return { state: 'infoRequest', name: '', instructions: '', prompts: () => [] }
        }
        return kbdiState(state)
    }

    async continueKeyboardInteractiveAuthentication (responses: string[]): Promise<AuthenticatedSSHClient | KeyboardInteractiveAuthenticationState> {
        this.assertNotDestructed()
        const state = await this.client.call<RawKbdiState>('ssh_auth_keyboard_interactive_respond', { responses })
        if (state.state === 'success') {
            return this.intoAuthenticated()
        }
        return kbdiState(state)
    }

    async authenticateWithAgent (username: string, connection: AgentConnectionSpec): Promise<AuthenticatedSSHClient | AuthFailure> {
        this.assertNotDestructed()
        return this.result(await this.client.call<SshAuthResult>('ssh_auth_agent', { username, agent: connection, publicKey: null }))
    }

    /**
     * Authenticate using SSH agent with a specific public key identity.
     * This is useful when you have multiple keys in the agent and want to use a specific one,
     * avoiding the server's authentication attempt limit.
     */
    async authenticateWithAgentIdentity (username: string, connection: AgentConnectionSpec, publicKey: SshPublicKey): Promise<AuthenticatedSSHClient | AuthFailure> {
        this.assertNotDestructed()
        return this.result(await this.client.call<SshAuthResult>('ssh_auth_agent', { username, agent: connection, publicKey: publicKey.base64() }))
    }

    async disconnect (): Promise<void> {
        this.destruct()
        await this.client.call('ssh_disconnect')
    }

    private intoAuthenticated (): AuthenticatedSSHClient {
        this.destruct()
        return new AuthenticatedSSHClient(this.client, this.events)
    }
}

export interface X11ChannelOpenEvent {
    readonly channel: NewChannel
    readonly clientAddress: string
    readonly clientPort: number
}

export interface TCPChannelOpenEvent {
    readonly channel: NewChannel
    readonly targetAddress: string
    readonly targetPort: number
    readonly clientAddress: string
    readonly clientPort: number
}

/** Extra: a native local (`-L`) or dynamic SOCKS5 (`-D`) forward run by the plugin. */
export type ForwardKind =
    | { kind: 'local', targetHost: string, targetPort: number }
    | { kind: 'dynamic' }

export class AuthenticatedSSHClient extends Destructible {
    readonly disconnect$: Observable<void>
    readonly x11ChannelOpen$: Observable<X11ChannelOpenEvent>
    readonly tcpChannelOpen$: Observable<TCPChannelOpenEvent>
    readonly agentChannelOpen$: Observable<NewChannel>
    /** Extra: connections and errors on forwards started with `startForward`. */
    readonly forward$: Observable<ForwardEvent>

    constructor (private client: SshClientHandle, private events: ClientEventInterface) {
        super()
        this.disconnect$ = this.events.disconnect$
        this.x11ChannelOpen$ = this.events.x11ChannelOpen$.pipe(map(([ch, address, port]) => ({
            channel: new NewChannel(ch),
            clientAddress: address,
            clientPort: port,
        })))
        this.tcpChannelOpen$ = this.events.tcpChannelOpen$.pipe(map(([ch, targetAddress, targetPort, clientAddress, clientPort]) => ({
            channel: new NewChannel(ch),
            targetAddress,
            targetPort,
            clientAddress,
            clientPort,
        })))
        this.agentChannelOpen$ = this.events.agentChannelOpen$.pipe(map(([ch]) => new NewChannel(ch)))
        this.forward$ = this.events.forward$.asObservable()
    }

    /** Extra: the IP the server was reached at; null behind a jump host or proxy */
    get peerAddress (): string|null {
        return this.client.peerAddress
    }

    /**
     * Extra: take over a connection another window authenticated and held
     * (`ssh_client_hold`); its held events are replayed. `null` if it disconnected meanwhile.
     */
    static async adopt (clientId: number): Promise<AuthenticatedSSHClient|null> {
        const events: ClientEventInterface = new ClientEventInterface(
            async () => false,
            (requestId, payload) => call('ssh_reply', { clientId, requestId, payload }),
        )
        events.clientId = clientId
        const client = new AuthenticatedSSHClient(new SshClientHandle(clientId), events)
        events.channel = channel<ClientEventEnvelope>(envelope => events.handle(envelope))
        if (!await call<boolean>('ssh_client_attach', { clientId, onEvent: events.channel })) {
            events.complete()
            return null
        }
        return client
    }

    /** Extra: the connection's plugin id. */
    get clientId (): number {
        return this.client.clientId
    }

    /** Extra: hold this connection's events for another window (`adopt` there). */
    async hold (): Promise<void> {
        await this.client.call('ssh_client_hold')
    }

    /** Extra: take the events back after a hold. `false` if the connection is gone. */
    async resume (): Promise<boolean> {
        // A new channel: one sent again would number its messages from 0 (see `StreamClient.resume`)
        this.events.channel = channel<ClientEventEnvelope>(envelope => this.events.handle(envelope))
        return this.client.call<boolean>('ssh_client_attach', { onEvent: this.events.channel })
    }

    /** Extra: the connection lives on in another window; this object goes quiet. */
    release (): void {
        this.events.release()
        this.destruct()
    }

    /** Extra: an active channel of this connection that another window held. */
    async adoptChannel (streamId: number): Promise<Channel> {
        return this.wrapChannel(await adoptChannelStream(streamId, this.events))
    }

    async openSessionChannel (): Promise<NewChannel> {
        const { channel } = await this.client.call<{ channel: number }>('ssh_open_session_channel')
        return new NewChannel(new NewSshChannel(channel, this.events))
    }

    async openTCPForwardChannel (options: {
        addressToConnectTo: string
        portToConnectTo: number
        originatorAddress: string
        originatorPort: number
    }): Promise<NewChannel> {
        const { channel } = await this.client.call<{ channel: number }>('ssh_open_direct_tcpip', options)
        return new NewChannel(new NewSshChannel(channel, this.events))
    }

    /** Remote forward (`-R`); resolves to the bound port (useful with port 0). */
    async forwardTCPPort (addressToBind: string, portToBind: number): Promise<number> {
        return this.client.call<number>('ssh_tcpip_forward', { address: addressToBind, port: portToBind })
    }

    async stopForwardingTCPPort (addressToBind: string, portToBind: number): Promise<void> {
        await this.client.call('ssh_cancel_tcpip_forward', { address: addressToBind, port: portToBind })
    }

    /** Extra: listen on `bindHost:bindPort` locally and tunnel connections natively. */
    async startForward (bindHost: string, bindPort: number, forward: ForwardKind): Promise<{ forwardId: number, port: number }> {
        return this.client.call('ssh_forward_start', { bindHost, bindPort, forward })
    }

    /** Extra. */
    async stopForward (forwardId: number): Promise<void> {
        await call('ssh_forward_stop', { forwardId })
    }

    async disconnect (): Promise<void> {
        this.destruct()
        await this.client.call('ssh_disconnect')
    }

    /**
     * Extra: the connection's round-trip time in milliseconds, from a `keepalive@openssh.com`
     * request. Rejects with kind `timeout` (default 10 s) or `closed`.
     */
    async ping (timeoutMs?: number): Promise<number> {
        this.assertNotDestructed()
        return (await this.client.call<{ ms: number }>('ssh_ping', { timeoutMs: timeoutMs ?? null })).ms
    }

    async activateChannel (ch: NewChannel): Promise<Channel> {
        const channel = await ch.take().activate()
        return this.wrapChannel(channel)
    }

    /** Extra: pipes the channel to a local target inside the plugin; closes it if that fails */
    async bridgeChannel (ch: NewChannel, target: BridgeTarget): Promise<void> {
        await ch.take().bridge(target)
    }

    /** Extra: `serverCommand` starts SFTP with exec of that command, for a broken subsystem path */
    async activateSFTP (ch: NewChannel, serverCommand?: string|null): Promise<SFTP> {
        const channel = await ch.take().activateSftp(serverCommand)
        return new SFTP(channel, this.events)
    }

    private async wrapChannel (channel: SshChannel): Promise<Channel> {
        const id = await channel.id()
        return new Channel(id, channel, this.events)
    }
}

// Prime the `isPageantRunning()` cache. Outside Tauri (tests) there is nothing to ask.
if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
    refreshPageantRunning().catch(() => null)
}
