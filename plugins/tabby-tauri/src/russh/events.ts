import { AsyncSubject, Subject } from 'rxjs'
import { NewSshChannel } from './channel'
import { PublicKeyInfo, SshPublicKey } from './keys'

/** Per-client events from the plugin (`ClientEventEnvelope` on `ssh_connect`'s `onEvent`). */
export type ClientEvent =
    | { event: 'hostKey', data: { requestId: number, key: PublicKeyInfo } }
    | { event: 'banner', data: { message: string } }
    | { event: 'disconnect', data: { reason?: string | null } }
    | { event: 'x11ChannelOpen', data: { channel: number, clientAddress: string, clientPort: number } }
    | { event: 'tcpChannelOpen', data: { channel: number, targetAddress: string, targetPort: number, clientAddress: string, clientPort: number } }
    | { event: 'agentChannelOpen', data: { channel: number } }
    | { event: 'forwardConnection', data: ForwardConnectionEvent }
    | { event: 'forwardError', data: ForwardErrorEvent }

export type ClientEventEnvelope = ClientEvent & { clientId: number }

/** A connection accepted on a native local/dynamic forward (`AuthenticatedSSHClient.startForward`). */
export interface ForwardConnectionEvent {
    forwardId: number
    clientAddress: string
    clientPort: number
    targetAddress: string
    targetPort: number
}

export interface ForwardErrorEvent {
    forwardId: number
    message: string
}

export type ForwardEvent =
    | { kind: 'connection' } & ForwardConnectionEvent
    | { kind: 'error' } & ForwardErrorEvent

interface Completable {
    complete: () => void
}

/** Counterpart of npm russh's `ClientEventInterface`. */
export class ClientEventInterface {
    clientId: number | null = null
    readonly disconnect$ = new Subject<void>()
    readonly x11ChannelOpen$ = new Subject<[NewSshChannel, string, number]>()
    readonly tcpChannelOpen$ = new Subject<[NewSshChannel, string, number, string, number]>()
    readonly agentChannelOpen$ = new Subject<[NewSshChannel]>()
    readonly banner$ = new AsyncSubject<string>()
    readonly forward$ = new Subject<ForwardEvent>()
    /** Extra: the reason the server or transport gave for the disconnect, if any. */
    disconnectReason: string | null = null
    /** Extra: the `onEvent` channel passed to Rust, kept to attach it again after a hold. */
    channel: unknown = null
    private released = false
    private live = new Set<Completable>()

    constructor (private serverKeyCallback: (key: SshPublicKey) => Promise<boolean>, private reply: (requestId: number, payload: unknown) => Promise<void>) { }

    /** Channels and SFTP sessions to complete when the client disconnects. */
    track (x: Completable): void {
        this.live.add(x)
    }

    untrack (x: Completable): void {
        this.live.delete(x)
    }

    /** Extra: the client lives on in another window: ignore everything from now on. */
    release (): void {
        this.released = true
        this.live.clear()
    }

    handle (envelope: ClientEventEnvelope): void {
        if (this.released) {
            return
        }
        switch (envelope.event) {
            case 'hostKey': {
                const { requestId, key } = envelope.data
                Promise.resolve()
                    .then(() => this.serverKeyCallback(new SshPublicKey(key)))
                    .catch(() => false)
                    .then(accept => this.reply(requestId, !!accept))
                    .catch(() => null)
                break
            }
            case 'banner':
                this.banner$.next(envelope.data.message)
                this.banner$.complete()
                break
            case 'disconnect':
                this.disconnectReason = envelope.data.reason ?? null
                this.disconnect$.next()
                setTimeout(() => this.complete())
                break
            case 'x11ChannelOpen': {
                const d = envelope.data
                this.x11ChannelOpen$.next([new NewSshChannel(d.channel, this), d.clientAddress, d.clientPort])
                break
            }
            case 'tcpChannelOpen': {
                const d = envelope.data
                this.tcpChannelOpen$.next([new NewSshChannel(d.channel, this), d.targetAddress, d.targetPort, d.clientAddress, d.clientPort])
                break
            }
            case 'agentChannelOpen':
                this.agentChannelOpen$.next([new NewSshChannel(envelope.data.channel, this)])
                break
            case 'forwardConnection':
                this.forward$.next({ kind: 'connection', ...envelope.data })
                break
            case 'forwardError':
                this.forward$.next({ kind: 'error', ...envelope.data })
                break
        }
    }

    complete (): void {
        for (const x of [...this.live]) {
            x.complete()
        }
        this.live.clear()
        this.disconnect$.complete()
        this.x11ChannelOpen$.complete()
        this.tcpChannelOpen$.complete()
        this.agentChannelOpen$.complete()
        this.banner$.complete()
        this.forward$.complete()
    }
}
