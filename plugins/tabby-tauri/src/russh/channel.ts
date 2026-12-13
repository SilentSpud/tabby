import { Observable } from 'rxjs'
import { call } from './backend'
import { BufferedSubject, Destructible } from './helpers'
import { ExitStatus, StreamReceiver } from './stream'
import { SftpChannel } from './sftp'
import type { ClientEventInterface } from './events'
import type { AgentConnectionSpec } from './agent'

/** Where the plugin can connect a pending channel natively (`ssh_channel_bridge`). */
export type BridgeTarget =
    | { kind: 'tcp', host: string, port: number }
    | { kind: 'unix', path: string }
    | { kind: 'agent', agent: AgentConnectionSpec }

/** The per-channel subjects (npm russh keeps these in `ClientEventInterface`). */
class ChannelSubjects {
    readonly data = new BufferedSubject<Uint8Array>()
    readonly extendedData = new BufferedSubject<[number, Uint8Array]>()
    readonly eof = new BufferedSubject<void>()
    readonly closed = new BufferedSubject<void>()
    readonly exit = new BufferedSubject<ExitStatus>()
    readonly error = new BufferedSubject<string>()

    complete (): void {
        this.data.complete()
        this.extendedData.complete()
        this.eof.complete()
        this.closed.complete()
        this.exit.complete()
        this.error.complete()
    }
}

/**
 * npm russh's native `NewSshChannel`: a channel the server opened or we opened, not yet
 * attached to anything. `id` is the plugin's pending channel id.
 */
export class NewSshChannel {
    constructor (readonly id: number, private events: ClientEventInterface) { }

    async activate (): Promise<SshChannel> {
        return openChannelStream(this.events, (onData, onEvent) => call<{ id: number }>('ssh_channel_activate', {
            channel: this.id,
            onData,
            onEvent,
        }))
    }

    async activateSftp (serverCommand?: string|null): Promise<SftpChannel> {
        return SftpChannel.start(this.id, this.events, serverCommand)
    }

    /** Extra: connect the channel to a local target inside the plugin (no IPC per byte). */
    async bridge (target: BridgeTarget): Promise<void> {
        await call('ssh_channel_bridge', { channel: this.id, target })
    }

    /** Extra: reject / close the channel without using it. */
    async drop (): Promise<void> {
        await call('ssh_channel_drop', { channel: this.id })
    }
}

/** Extra: an active channel stream that another window held for this one (`stream_attach`). */
export function adoptChannelStream (streamId: number, events: ClientEventInterface): Promise<SshChannel> {
    return openChannelStream(events, async (onData, onEvent) => {
        await call('stream_attach', { id: streamId, onData, onEvent })
        return { id: streamId }
    })
}

async function openChannelStream (events: ClientEventInterface, open: (onData: unknown, onEvent: unknown) => Promise<{ id: number }>): Promise<SshChannel> {
    const subjects = new ChannelSubjects()
    const receiver = new StreamReceiver({
        data: d => subjects.data.next(d),
        extendedData: (ext, d) => subjects.extendedData.next([ext, d]),
        eof: () => subjects.eof.next(),
        exit: s => subjects.exit.next(s),
        error: m => subjects.error.next(m),
        closed: () => {
            subjects.closed.next()
            subjects.complete()
            events.untrack(subjects)
        },
    })
    events.track(subjects)
    try {
        const { id } = await open(receiver.onData, receiver.onEvent)
        receiver.attach(id)
        return new SshChannel(id, receiver, subjects)
    } catch (e) {
        events.untrack(subjects)
        throw e
    }
}

/** npm russh's native `SshChannel`: an activated channel; `id()` is its stream id. */
export class SshChannel {
    constructor (
        private readonly streamId: number,
        readonly stream: StreamReceiver,
        readonly subjects: ChannelSubjects,
    ) { }

    async id (): Promise<number> {
        return this.streamId
    }

    async requestPty (term: string, colWidth: number, rowHeight: number, pixWidth: number, pixHeight: number): Promise<void> {
        await call('ssh_channel_request_pty', { id: this.streamId, term, cols: colWidth, rows: rowHeight, pixWidth, pixHeight })
    }

    async requestShell (): Promise<void> {
        await call('ssh_channel_request_shell', { id: this.streamId })
    }

    async requestExec (command: string): Promise<void> {
        await call('ssh_channel_request_exec', { id: this.streamId, command })
    }

    async requestSubsystem (name: string): Promise<void> {
        await call('ssh_channel_request_subsystem', { id: this.streamId, name })
    }

    async requestEnv (name: string, value: string): Promise<boolean> {
        return call<boolean>('ssh_channel_request_env', { id: this.streamId, name, value })
    }

    async requestX11Forwarding (singleConnection: boolean, x11Protocol: string, x11Cookie: string, screen: number): Promise<void> {
        await call('ssh_channel_request_x11', {
            id: this.streamId,
            singleConnection,
            authProtocol: x11Protocol,
            authCookie: x11Cookie,
            screenNumber: screen,
        })
    }

    async requestAgentForwarding (): Promise<void> {
        await call('ssh_channel_request_agent_forwarding', { id: this.streamId })
    }

    async windowChange (colWidth: number, rowHeight: number, pixWidth: number, pixHeight: number): Promise<void> {
        await call('ssh_channel_window_change', { id: this.streamId, cols: colWidth, rows: rowHeight, pixWidth, pixHeight })
    }

    async signal (signal: string): Promise<void> {
        await call('ssh_channel_signal', { id: this.streamId, signal })
    }

    async data (data: Uint8Array): Promise<void> {
        await this.stream.write(data)
    }

    async eof (): Promise<void> {
        await this.stream.eof()
    }

    async close (): Promise<void> {
        await this.stream.close()
    }
}

export class NewChannel {
    private inner: NewSshChannel | null

    constructor (inner: NewSshChannel | null) {
        this.inner = inner
    }

    take (): NewSshChannel {
        if (this.inner === null) {
            throw new Error('Channel already taken')
        }
        const inner = this.inner
        this.inner = null
        return inner
    }
}

export interface PTYSize {
    columns: number
    rows: number
    pixWidth: number
    pixHeight: number
}

export interface X11Options {
    singleConnection: boolean
    authProtocol: string
    authCookie: string
    screenNumber: number
}

export class Channel extends Destructible {
    readonly data$: Observable<Uint8Array>
    readonly extendedData$: Observable<[number, Uint8Array]>
    readonly eof$: Observable<void>
    readonly closed$: Observable<void>
    /** Extra: `exit-status` / `exit-signal` of the remote command. */
    readonly exit$: Observable<ExitStatus>
    /** Extra: transport errors on this channel (a `closed$` follows). */
    readonly error$: Observable<string>
    private inner: SshChannel

    constructor (readonly id: number, inner: SshChannel, _events?: ClientEventInterface) {
        super()
        this.inner = inner
        this.data$ = inner.subjects.data.observable
        this.extendedData$ = inner.subjects.extendedData.observable
        this.eof$ = inner.subjects.eof.observable
        this.closed$ = inner.subjects.closed.observable
        this.exit$ = inner.subjects.exit.observable
        this.error$ = inner.subjects.error.observable
    }

    async take (): Promise<SshChannel> {
        this.assertNotDestructed()
        this.destruct()
        return this.inner
    }

    async requestShell (): Promise<void> {
        this.assertNotDestructed()
        await this.inner.requestShell()
    }

    async requestExec (command: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.requestExec(command)
    }

    /** Extra. */
    async requestSubsystem (name: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.requestSubsystem(name)
    }

    /** Extra: resolves to whether the server accepted the variable. */
    async requestEnv (name: string, value: string): Promise<boolean> {
        this.assertNotDestructed()
        return this.inner.requestEnv(name, value)
    }

    async requestAgentForwarding (): Promise<void> {
        this.assertNotDestructed()
        await this.inner.requestAgentForwarding()
    }

    async requestPTY (terminal: string, opts: PTYSize): Promise<void> {
        this.assertNotDestructed()
        await this.inner.requestPty(terminal, opts.columns, opts.rows, opts.pixWidth, opts.pixHeight)
    }

    async requestX11Forwarding (options: X11Options): Promise<void> {
        this.assertNotDestructed()
        await this.inner.requestX11Forwarding(options.singleConnection, options.authProtocol, options.authCookie, options.screenNumber)
    }

    async resizePTY (size: PTYSize): Promise<void> {
        this.assertNotDestructed()
        await this.inner.windowChange(size.columns, size.rows, size.pixWidth, size.pixHeight)
    }

    /** Extra. */
    async signal (signal: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.signal(signal)
    }

    async write (data: Uint8Array): Promise<void> {
        this.assertNotDestructed()
        await this.inner.data(data)
    }

    async eof (): Promise<void> {
        await this.inner.eof()
    }

    async close (): Promise<void> {
        await this.inner.close()
    }

    /** Extra: hold the output for another window (a tab moving there). */
    async hold (): Promise<void> {
        await this.inner.stream.hold()
    }

    /** Extra: take a held channel back. */
    async resume (): Promise<void> {
        await this.inner.stream.resume()
    }

    /** Extra: the channel lives on in another window; this object goes quiet. */
    release (): void {
        this.inner.stream.release()
        this.destruct()
    }
}
