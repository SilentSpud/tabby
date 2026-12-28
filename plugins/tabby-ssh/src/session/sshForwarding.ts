import colors from 'ansi-colors'
import { Observable } from 'rxjs'
import { _, Backend, ConfigService, Logger, NotificationsService, TranslateService, hostInfo } from 'tabby-core'
import { Socket } from '../net'
import { SSHProfile, PortForwardType, ForwardedPortConfig } from '../api'
import * as russh from '../russh'
import { ForwardedPort } from './forwards'
import { X11Socket } from './x11'
import { bridgeSocketToChannel } from './socketChannel'

/** What the forwards and server-opened channels read from their {@link SSHSession}, live */
export interface SSHForwardingHost {
    readonly ssh: russh.SSHClient|russh.AuthenticatedSSHClient
    readonly open: boolean
    readonly agentForward: boolean
    readonly willDestroy$: Observable<void>
    readonly isWeb: boolean
    readonly logger: Logger
    readonly config: ConfigService
    readonly backend: Backend
    readonly notifications: NotificationsService
    readonly translate: TranslateService
    emitServiceMessage (msg: string): void
    getAgentConnectionSpec (): Promise<russh.AgentConnectionSpec|null>
}

/** Port forwards, and the forwarded, X11 and agent channels the server opens */
export class SSHForwarding {
    forwardedPorts: ForwardedPort[] = []
    /** A shell channel of this connection requested X11 forwarding (see `handleX11ChannelOpen`) */
    x11Requested = false
    private pendingProfileForwards = new Map<string, Promise<void>>()

    constructor (private host: SSHForwardingHost) { }

    /** Forwarded connections, X11 and agent channels the server opens on an authenticated connection */
    handleServerChannels (ssh: russh.AuthenticatedSSHClient): void {
        ssh.tcpChannelOpen$.subscribe(async event => {
            this.host.logger.info(`Incoming forwarded connection: ${event.clientAddress}:${event.clientPort} -> ${event.targetAddress}:${event.targetPort}`)

            const channel = await ssh.activateChannel(event.channel)

            // Only remote forwards: a server claiming a local forward's address would reach its target here
            const forward = this.forwardedPorts.find(x => x.type === PortForwardType.Remote && x.port === event.targetPort && x.host === event.targetAddress)
            if (!forward) {
                this.host.emitServiceMessage(colors.bgRed.black(' X ') + ` Rejected incoming forwarded connection for unrecognized port ${event.targetAddress}:${event.targetPort}`)
                channel.close()
                return
            }

            const socket = new Socket()
            socket.connect(forward.targetPort, forward.targetAddress)
            socket.on('error', e => {
                // The bridge below closes the channel once the failed socket closes.
                this.host.logger.warn(`Could not forward the remote connection to ${forward.targetAddress}:${forward.targetPort}: ${e}`)
            })

            this.setupSocketChannelEvents(channel, socket, 'Remote forward')

            socket.on('connect', () => {
                this.host.logger.info('Connection forwarded')
            })
        })

        ssh.x11ChannelOpen$.subscribe(event => {
            this.handleX11ChannelOpen(event).catch(error => this.host.logger.error('X11 channel failed:', error))
        })

        ssh.agentChannelOpen$.subscribe(async newChannel => {
            if (!this.host.agentForward) {
                this.host.logger.warn('Rejecting unsolicited agent channel: agent forwarding is disabled')
                await (await ssh.activateChannel(newChannel)).close()
                return
            }

            const spec = await this.host.getAgentConnectionSpec()
            if (!spec) {
                await (await ssh.activateChannel(newChannel)).close()
                return
            }

            // Natively: the remote's EOF has to close the agent connection, which a relay
            // through the channel events missed, leaking one per request (Eugeny/tabby#12047)
            await ssh.bridgeChannel(newChannel, { kind: 'agent', agent: spec }).catch(error => {
                this.host.logger.warn('Could not forward the agent channel:', error)
            })
        })
    }

    /**
     * A server-opened X11 channel. Accepted only on a connection where a shell channel asked for
     * X11 forwarding (like OpenSSH): otherwise a malicious server could reach the local X
     * display (keystrokes, screen contents) without the user having enabled X11 forwarding.
     */
    async handleX11ChannelOpen (event: russh.X11ChannelOpenEvent): Promise<void> {
        this.host.logger.info(`Incoming X11 connection from ${event.clientAddress}:${event.clientPort}`)

        if (!(this.host.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open X11 channel before auth')
        }

        const channel = await this.host.ssh.activateChannel(event.channel)

        if (!this.x11Requested) {
            this.host.logger.warn('Rejecting unsolicited X11 channel: X11 forwarding was not requested')
            this.host.emitServiceMessage(colors.bgRed.black(' X ') + ' Rejected an X11 connection: X11 forwarding is not enabled for this connection')
            await channel.close()
            return
        }

        const displaySpec = (this.host.config.store.ssh.x11Display || await X11Socket.getEnvironmentDisplay(this.host.backend)) ?? 'localhost:0'
        this.host.logger.debug(`Trying display ${displaySpec}`)

        const socket = new X11Socket()
        try {
            const x11Stream = await socket.connect(displaySpec)
            this.host.logger.info('Connection forwarded')
            this.setupSocketChannelEvents(channel, x11Stream, 'X11 forward')
        } catch (e) {
            this.host.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not connect to the X server: ${e}`)
            this.host.emitServiceMessage(`    Tabby tried to connect to ${JSON.stringify(X11Socket.resolveDisplaySpec(displaySpec))} based on the DISPLAY environment var (${displaySpec})`)
            if (hostInfo.platform === 'win32') {
                this.host.emitServiceMessage('    To use X forwarding, you need a local X server, e.g.:')
                this.host.emitServiceMessage('    * VcXsrv: https://sourceforge.net/projects/vcxsrv/')
                this.host.emitServiceMessage('    * Xming: https://sourceforge.net/projects/xming/')
            }
            channel.close()
        }
    }

    /** Every listener closes with the session */
    stopLocalListeners (): void {
        for (const port of this.forwardedPorts) {
            port.stopLocalListener()
        }
    }

    /** Closes the local listeners so another window can bind their ports; the forwards stay listed */
    holdLocalForwards (): void {
        for (const fw of this.forwardedPorts) {
            if (fw.type !== PortForwardType.Remote) {
                fw.stopLocalListener()
            }
        }
    }

    /** Binds the held local forwards again after a failed move */
    resumeLocalForwards (): Promise<void> {
        return this.rebindLocalForwards(this.forwardedPorts.filter(fw => fw.type !== PortForwardType.Remote))
    }

    /** The forwards as another window takes them over ({@link adoptForwards}) */
    getTransferState (): ForwardedPortConfig[] {
        return this.forwardedPorts.map(fw => ({
            type: fw.type,
            host: fw.host,
            port: fw.port,
            targetAddress: fw.targetAddress,
            targetPort: fw.targetPort,
            description: fw.description,
        }))
    }

    /** Takes over the forwards of a connection moved from another window */
    adoptForwards (configs: ForwardedPortConfig[]): Promise<void> {
        const forwards = configs.map(config => Object.assign(new ForwardedPort(), config))
        // Remote forwards stay bound on the server; their connections now arrive here
        this.forwardedPorts.push(...forwards.filter(fw => fw.type === PortForwardType.Remote))
        return this.rebindLocalForwards(forwards.filter(fw => fw.type !== PortForwardType.Remote))
    }

    private async rebindLocalForwards (forwards: ForwardedPort[]): Promise<void> {
        this.forwardedPorts = this.forwardedPorts.filter(fw => !forwards.includes(fw))
        await Promise.all(forwards.map(fw => this.addPortForward(fw).catch(e => {
            this.host.notifications.error(
                this.host.translate.instant(_('Failed to forward port {fw}'), { fw: fw.toString() }),
                e.toString(),
            )
        })))
    }

    /** Adds the profile's forwards this connection lacks; a reused connection keeps the union of its tabs' forwards. */
    async applyProfilePortForwards (profile: SSHProfile): Promise<void> {
        if (this.host.isWeb) {
            return
        }
        // Identity of a tunnel: descriptions don't matter, nor a dynamic forward's unused target
        const keyFor = (port: ForwardedPort) => JSON.stringify([
            port.type, port.host, port.port,
            ...port.type === PortForwardType.Dynamic ? [] : [port.targetAddress, port.targetPort],
        ])
        await Promise.all(profile.options.forwardedPorts.map(async fwConfig => {
            const fw = Object.assign(new ForwardedPort(), fwConfig)
            const key = keyFor(fw)
            if (this.forwardedPorts.some(port => keyFor(port) === key)) {
                return
            }
            const pending = this.pendingProfileForwards.get(key)
            if (pending) {
                return pending
            }
            const adding = this.addPortForward(fw).catch(e => {
                this.host.notifications.error(
                    this.host.translate.instant(_('Failed to forward port {fw}'), { fw: fw.toString() }),
                    e.toString(),
                )
            }).finally(() => this.pendingProfileForwards.delete(key))
            this.pendingProfileForwards.set(key, adding)
            return adding
        }))
    }

    async addPortForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Local || fw.type === PortForwardType.Dynamic) {
            await fw.startLocalListener(async (accept, reject, sourceAddress, sourcePort, targetAddress, targetPort) => {
                this.host.logger.info(`New connection on ${fw}`)
                const ssh = this.host.ssh
                if (!(ssh instanceof russh.AuthenticatedSSHClient)) {
                    this.host.logger.error(`Connection while unauthenticated on ${fw}`)
                    reject()
                    return
                }
                const channel = await ssh.activateChannel(await ssh.openTCPForwardChannel({
                    addressToConnectTo: targetAddress,
                    portToConnectTo: targetPort,
                    originatorAddress: sourceAddress ?? '127.0.0.1',
                    originatorPort: sourcePort ?? 0,
                }).catch(err => {
                    this.host.logger.warn(`Remote has rejected the forwarded connection to ${targetAddress}:${targetPort} via ${fw}: ${err}`)
                    reject()
                    throw err
                }))
                const socket = accept()

                this.setupSocketChannelEvents(channel, socket, 'Local forward')
            }).then(() => {
                if (!this.host.open) {
                    fw.stopLocalListener()
                    throw new Error('Connection closed before the port forward was ready')
                }
                this.host.logger.info(`Forwarded ${fw}`)
                this.forwardedPorts.push(fw)
            }).catch(e => {
                this.host.logger.error(`Failed to forward port ${fw}: ${e}`)
                throw e
            })
        }
        if (fw.type === PortForwardType.Remote) {
            if (!(this.host.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot add remote port forward before auth')
            }
            const ssh = this.host.ssh
            await this.requestRemoteForward(ssh, fw)
            if (!this.host.open) {
                // Nothing would serve it; the server may already be gone, so cancelling is best-effort
                ssh.stopForwardingTCPPort(fw.host, fw.port).catch(err => {
                    this.host.logger.warn(`Could not cancel ${fw} after the connection closed: ${err}`)
                })
                throw new Error('Connection closed before the port forward was ready')
            }
            this.host.logger.info(`Forwarded ${fw}`)
            this.forwardedPorts.push(fw)
        }
    }

    /** Retries while the server denies the port: a previous session of ours may still hold it. */
    async requestRemoteForward (ssh: russh.AuthenticatedSSHClient, fw: ForwardedPort, attempts = 3, retryDelay = 700): Promise<void> {
        for (let attempt = 1; ; attempt++) {
            try {
                await ssh.forwardTCPPort(fw.host, fw.port)
                return
            } catch (err) {
                if (attempt >= attempts || err?.kind !== 'requestDenied') {
                    this.host.logger.error(`Remote rejected port forwarding for ${fw}: ${err}`)
                    throw err
                }
                this.host.logger.warn(`Remote denied ${fw} (attempt ${attempt}/${attempts}), retrying`)
                await new Promise(resolve => setTimeout(resolve, retryDelay))
            }
        }
    }

    /**
     * sshd keeps a remote forward bound while its side of the session lives, which can outlast
     * our connection (e.g. behind a proxy), so cancel them while the connection still works.
     * Bounded: a half-dead connection must not hold up teardown.
     */
    async cancelRemoteForwards (timeout = 2000): Promise<void> {
        if (!(this.host.ssh instanceof russh.AuthenticatedSSHClient)) {
            return
        }
        const ssh = this.host.ssh
        const cancels = this.forwardedPorts.filter(fw => fw.type === PortForwardType.Remote).map(fw =>
            ssh.stopForwardingTCPPort(fw.host, fw.port).catch(err => {
                this.host.logger.warn(`Failed to cancel remote forward ${fw}: ${err}`)
            }))
        if (!cancels.length) {
            return
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
            Promise.all(cancels),
            new Promise<void>(resolve => {
                timer = setTimeout(() => {
                    this.host.logger.warn('Timed out cancelling remote forwards')
                    resolve()
                }, timeout)
            }),
        ])
        clearTimeout(timer)
    }

    async removePortForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Local || fw.type === PortForwardType.Dynamic) {
            fw.stopLocalListener()
            this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        }
        if (fw.type === PortForwardType.Remote) {
            if (!(this.host.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot remove remote port forward before auth')
            }
            await this.host.ssh.stopForwardingTCPPort(fw.host, fw.port)
            this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        }
        this.host.logger.info(`Stopped forwarding ${fw}`)
    }

    private setupSocketChannelEvents (channel: russh.Channel, socket: Socket, logPrefix: string): void {
        bridgeSocketToChannel(channel, socket, this.host.logger, logPrefix, this.host.willDestroy$)
    }
}
