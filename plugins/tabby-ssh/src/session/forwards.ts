import { Server, Socket, createServer, createSocksServer } from '../net'

import { ForwardedPortConfig, PortForwardType } from '../api'

/** A {@link ForwardedPortConfig} with its local listener. */
export class ForwardedPort implements ForwardedPortConfig {
    type: PortForwardType
    host = '127.0.0.1'
    port: number
    targetAddress: string
    targetPort: number
    description: string

    private listener: Server|null = null

    /** Listens for a local or dynamic forward, calling `callback` for each connection to accept or reject. Throws for remote forwards. */
    async startLocalListener (callback: (accept: () => Socket, reject: () => void, sourceAddress: string|null, sourcePort: number|null, targetAddress: string, targetPort: number) => void): Promise<void> {
        if (this.type === PortForwardType.Local) {
            const listener = this.listener = createServer(s => callback(
                () => s,
                () => s.destroy(),
                s.remoteAddress ?? null,
                s.remotePort ?? null,
                this.targetAddress,
                this.targetPort,
            ))
            return new Promise((resolve, reject) => {
                listener.listen(this.port, this.host)
                listener.on('error', reject)
                listener.on('listening', resolve)
            })
        } else if (this.type === PortForwardType.Dynamic) {
            return new Promise((resolve, reject) => {
                // SOCKS5 without authentication; the handshake runs in Rust (crates/tabby-net).
                const listener = this.listener = createSocksServer((info, acceptConnection, rejectConnection) => {
                    callback(
                        () => acceptConnection(),
                        () => rejectConnection(),
                        null,
                        null,
                        info.dstAddr,
                        info.dstPort,
                    )
                })
                listener.on('error', reject)
                listener.listen(this.port, this.host, resolve)
            })
        } else {
            throw new Error('Invalid forward type for a local listener')
        }
    }

    /** Stops accepting new connections. */
    stopLocalListener (): void {
        this.listener?.close()
    }

    toString (): string {
        if (this.type === PortForwardType.Local) {
            return `(local) ${this.host}:${this.port} → (remote) ${this.targetAddress}:${this.targetPort}`
        } if (this.type === PortForwardType.Remote) {
            return `(remote) ${this.host}:${this.port} → (local) ${this.targetAddress}:${this.targetPort}`
        } else {
            return `(dynamic) ${this.host}:${this.port}`
        }
    }
}
