import { WebSocketConnectOptions, _ } from 'tabby-core'
import { ConnectableTerminalProfile, InputProcessingOptions, LoginScriptsOptions, StreamProcessingOptions } from 'tabby-terminal'
import { base64, createProtocol, K8S_SUBPROTOCOLS, WebSocketInputFrames, WebSocketProtocol, WebSocketProtocolMode } from './protocols'
import { withQueryParam } from './url'

/** Raw mode: where the saved credential goes */
export type WebSocketAuthPlacement = 'none'|'query'|'subprotocol'|'bearer'|'basic'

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

/** Thrown for a profile the transport can't carry out; the message is untranslated */
export class WebSocketOptionsError extends Error { }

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
    const mode = options.mode ?? 'raw'
    let url = options.url.trim()
    const headers = nativeTransport ? parseHeaders(options.headers) : []
    if (!nativeTransport && parseHeaders(options.headers).length) {
        throw new WebSocketOptionsError(_('Custom headers need the desktop app'))
    }
    const subprotocols = splitSubprotocols(options.subprotocol)
    const configured = subprotocols.filter(p => p !== credential)

    if (mode === 'raw' && credential !== null) {
        const auth = options.auth ?? 'none'
        if (auth === 'query') {
            url = withQueryParam(url, options.authParam?.trim() || 'token', credential)
        } else if (auth === 'subprotocol') {
            subprotocols.push(credential)
        } else if (auth === 'bearer' || auth === 'basic') {
            if (!nativeTransport) {
                throw new WebSocketOptionsError(_('An Authorization header needs the desktop app; send the credential in the query string or as a subprotocol instead'))
            }
            headers.push(['Authorization', auth === 'bearer' ? `Bearer ${credential}` : `Basic ${base64(new TextEncoder().encode(credential))}`])
        }
    }
    // ttyd -c checks Basic auth on the upgrade too, which only the native transport can send
    if (mode === 'ttyd' && credential !== null && nativeTransport) {
        headers.push(['Authorization', `Basic ${base64(new TextEncoder().encode(credential))}`])
    }

    const protocol = createProtocol(mode, {
        subprotocols,
        inputFrames: options.inputFrames,
        credential: mode === 'raw' ? null : credential,
    })
    return {
        connect: {
            url,
            protocols: protocol.subprotocols,
            headers,
            acceptInvalidCertificates: !!options.acceptInvalidCertificates,
            pingIntervalMs: Math.max(0, options.pingInterval ?? 0) * 1000,
        },
        protocol,
        shownProtocols: mode === 'raw' ? configured : mode === 'k8s' ? [...K8S_SUBPROTOCOLS] : protocol.subprotocols,
    }
}

/** Whether a mode uses the saved credential at all */
export function usesCredential (options: Pick<WebSocketProfileOptions, 'mode'|'auth'>): boolean {
    return options.mode === 'ttyd' || options.mode === 'k8s' || (options.auth ?? 'none') !== 'none'
}
