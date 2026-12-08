import type { Observable } from 'rxjs'

/**
 * A TCP socket proxied by the tabby-web server (`SocketProxy` in tabby-web's
 * frontend), as returned by `WebConnector.createSocket()`.
 */
export interface WebConnectorSocket {
    connect$: Observable<void>
    data$: Observable<Uint8Array|ArrayBuffer|number[]>
    error$: Observable<any>
    connect (port: number, host: string): void
    write (data: Uint8Array): void
    close (error?: any): void
}

/**
 * The object the tabby-web page hands to the app (`window.__connector__`).
 * Only `loadConfig`, `saveConfig` and `getAppVersion` are required.
 */
export interface WebConnector {
    loadConfig (): Promise<string>|string
    saveConfig (content: string): Promise<void>|void
    getAppVersion (): string
    createSocket? (): WebConnectorSocket
    /** Called with the root injector once all plugins have started (optional; used by tests and embedders) */
    onAppStarted? (injector: unknown): void
    [key: string]: any
}

/** DI token for the connector (same string token as the Angular build) */
export const WEB_CONNECTOR = 'WEB_CONNECTOR'

export interface ResolveConnectorOptions {
    /** Give up after this long (ms) */
    timeout?: number
    /** For tests */
    window?: Window & typeof globalThis
}

function isConnector (value: unknown): value is WebConnector {
    return !!value && typeof (value as WebConnector).loadConfig === 'function'
}

/** The connector, if the host page has already set it */
export function findWebConnector (win: any = globalThis): WebConnector|null {
    return isConnector(win.__connector__) ? win.__connector__ : null
}

/**
 * Gets the connector from the tabby-web page. The app runs in an iframe there:
 * it posts `request-connector` to the parent, which sets
 * `iframe.contentWindow.__connector__` and may answer `connector-ready`.
 * Polls as well, since older pages only set the property.
 */
export function resolveWebConnector (options: ResolveConnectorOptions = {}): Promise<WebConnector> {
    const win = options.window ?? window
    const existing = findWebConnector(win)
    if (existing) {
        return Promise.resolve(existing)
    }
    return new Promise((resolve, reject) => {
        const finish = (connector: WebConnector|null, error?: Error) => {
            clearInterval(poll)
            clearTimeout(timer)
            win.removeEventListener('message', onMessage)
            if (connector) {
                resolve(connector)
            } else {
                reject(error)
            }
        }
        const check = () => {
            const connector = findWebConnector(win)
            if (connector) {
                finish(connector)
            }
        }
        const onMessage = (event: MessageEvent) => {
            if (event.data === 'connector-ready') {
                check()
            }
        }
        win.addEventListener('message', onMessage)
        const poll = setInterval(check, 50)
        const timer = setTimeout(() => {
            finish(null, new Error('The tabby-web page did not provide a connector (window.__connector__)'))
        }, options.timeout ?? 15000)
        if (win.parent !== win) {
            win.parent.postMessage('request-connector', '*')
        }
    })
}
