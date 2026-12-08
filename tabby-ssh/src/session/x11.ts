import { Socket, SocketConnectOpts } from '../../../tabby-tauri/src/net'
import { Subject } from 'rxjs'
import { Backend, hostInfo } from 'tabby-core'

export class X11Socket {
    error$ = new Subject<Error>()
    private socket: Socket | null = null

    /** The local `DISPLAY` environment variable, if any */
    static async getEnvironmentDisplay (backend: Backend): Promise<string|null> {
        try {
            return (await backend.system.envVars()).DISPLAY || null
        } catch {
            return null
        }
    }

    /** Resolves an X11 display spec (`host:display.screen`, `:0`, a socket path); defaults to `localhost:0` */
    static resolveDisplaySpec (spec?: string|null): SocketConnectOpts {
        // eslint-disable-next-line prefer-const, @typescript-eslint/no-unused-vars
        let [_, xHost, xDisplay] = /^(.+)?:(\d+)(?:\.(\d+))?$/.exec(spec ?? 'localhost:0') ?? [undefined, undefined, undefined]
        if (hostInfo.platform === 'win32') {
            xHost ??= 'localhost'
        } else {
            xHost ??= 'unix'
        }

        if (spec?.startsWith('/')) {
            xHost = spec
        }

        const display = parseInt(xDisplay ?? '0')
        const port = display < 100 ? display + 6000 : display

        if (xHost === 'unix') {
            xHost = `/tmp/.X11-unix/X${display}`
        }

        if (xHost.startsWith('/')) {
            return {
                path: xHost,
            }
        } else {
            return {
                host: xHost,
                port: port,
            }
        }
    }

    connect (spec: string): Promise<Socket> {
        this.socket = new Socket()
        return new Promise((resolve, reject) => {
            this.socket!.on('connect', () => {
                resolve(this.socket!)
            })
            this.socket!.on('error', e => {
                this.error$.next(e)
                reject(e)
            })
            this.socket!.connect(X11Socket.resolveDisplaySpec(spec))
        })
    }

    destroy (): void {
        this.socket?.destroy()
    }
}
