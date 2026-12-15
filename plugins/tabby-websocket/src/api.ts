import { WebSocketConnectOptions, _ } from 'tabby-core'
import { ConnectableTerminalProfile, InputProcessingOptions, LoginScriptsOptions, StreamProcessingOptions } from 'tabby-terminal'
import { MODES, WebSocketAuthPlacement, WebSocketInputFrames, WebSocketMode, WebSocketOptionsError, WebSocketProtocol, WebSocketProtocolMode, WebSocketUpgrade } from './protocols'

export { WebSocketOptionsError, type WebSocketAuthPlacement }

export interface WebSocketProfileOptions extends StreamProcessingOptions, LoginScriptsOptions {
    url: string
    mode: WebSocketProtocolMode
    /** Raw mode: comma-separated subprotocols to offer */
    subprotocol: string|null
    inputFrames: WebSocketInputFrames
    auth: WebSocketAuthPlacement
    /** Query parameter for `auth: 'query'` */
    authParam: string|null
    /** `Name: value` per line; desktop only */
    headers: string|null
    /** Self-signed `wss` certificates; desktop only */
    acceptInvalidCertificates: boolean
    /** Seconds between pings, 0 for none; desktop only */
    pingInterval: number
    input: InputProcessingOptions
}

export interface WebSocketProfile extends ConnectableTerminalProfile {
    options: WebSocketProfileOptions
}

export function parseHeaders (text: string|null|undefined): [string, string][] {
    const headers: [string, string][] = []
    for (const line of (text ?? '').split(/\r?\n/)) {
        if (!line.trim()) {
            continue
        }
        const colon = line.indexOf(':')
        if (colon <= 0) {
            throw new WebSocketOptionsError(_('Headers go one per line as Name: value'))
        }
        headers.push([line.substring(0, colon).trim(), line.substring(colon + 1).trim()])
    }
    return headers
}

export function splitSubprotocols (value: string|null|undefined): string[] {
    return (value ?? '').split(',').map(x => x.trim()).filter(x => x)
}

/**
 * The connection and message codec for a profile. `nativeTransport` is false where the page's
 * `WebSocket` has to be used, which can send neither headers nor pings.
 */
export function buildConnection (options: WebSocketProfileOptions, credential: string|null, nativeTransport: boolean): {
    connect: WebSocketConnectOptions
    protocol: WebSocketProtocol
    /** The offered subprotocols that carry no credential, so the negotiated one may be shown */
    shownProtocols: string[]
} {
    const mode = modeOf(options)
    const headers = nativeTransport ? parseHeaders(options.headers) : []
    if (!nativeTransport && parseHeaders(options.headers).length) {
        throw new WebSocketOptionsError(_('Custom headers need the desktop app'))
    }
    const upgrade: WebSocketUpgrade = { url: options.url.trim(), subprotocols: splitSubprotocols(options.subprotocol), headers }
    const configured = upgrade.subprotocols.filter(p => p !== credential)
    if (credential !== null) {
        mode.applyAuth(upgrade, options, credential, nativeTransport)
    }

    const protocol = mode.create({
        subprotocols: upgrade.subprotocols,
        inputFrames: options.inputFrames,
        credential,
    })
    return {
        connect: {
            url: upgrade.url,
            protocols: protocol.subprotocols,
            headers: upgrade.headers,
            acceptInvalidCertificates: !!options.acceptInvalidCertificates,
            pingIntervalMs: Math.max(0, options.pingInterval ?? 0) * 1000,
        },
        protocol,
        shownProtocols: mode.shownProtocols(protocol, configured),
    }
}

export function modeOf (options: Pick<WebSocketProfileOptions, 'mode'>): WebSocketMode {
    return MODES[options.mode] ?? MODES.raw
}

/** Whether a mode uses the saved credential at all */
export function usesCredential (options: Pick<WebSocketProfileOptions, 'mode'|'auth'>): boolean {
    return modeOf(options).usesCredential(options)
}
