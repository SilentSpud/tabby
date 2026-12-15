/**
 * What goes inside the WebSocket messages, per profile mode. Pure, so each mode is tested alone.
 */
import { _, concatBytes, stringToBytes } from 'tabby-core'
import { withQueryParam } from './url'

export type WebSocketProtocolMode = 'raw'|'ttyd'|'k8s'
/** Raw mode: how keystrokes are sent (xterm.js's attach addon sends text) */
export type WebSocketInputFrames = 'text'|'binary'

export type Outgoing = string|Uint8Array

export interface Incoming {
    output?: Uint8Array
    /** ttyd's window title */
    title?: string
    /** Kubernetes' status channel: how the command ended */
    status?: { success: boolean, message: string }
}

export interface WebSocketProtocol {
    /** Subprotocols to offer, most preferred first */
    readonly subprotocols: string[]
    /** Sent once the socket is open */
    handshake (columns: number, rows: number): Outgoing[]
    encodeInput (data: Uint8Array): Outgoing
    /** Null where the protocol has no resize message */
    encodeResize (columns: number, rows: number): Outgoing|null
    decode (message: string|Uint8Array): Incoming
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

/**
 * xterm.js's `@xterm/addon-attach`: every message is terminal data, text frames as UTF-8. Input
 * goes as text, but bytes that aren't UTF-8 (a ZMODEM upload) go binary, as the addon's `onBinary`
 */
export class RawProtocol implements WebSocketProtocol {
    constructor (readonly subprotocols: string[], private inputFrames: WebSocketInputFrames = 'text') { }

    handshake (): Outgoing[] {
        return []
    }

    encodeInput (data: Uint8Array): Outgoing {
        if (this.inputFrames === 'binary') {
            return data
        }
        try {
            return strictUtf8.decode(data)
        } catch {
            return data
        }
    }

    encodeResize (): Outgoing|null {
        return null
    }

    decode (message: string|Uint8Array): Incoming {
        return { output: typeof message === 'string' ? stringToBytes(message) : message }
    }
}

const TTYD_INPUT = 0x30
const TTYD_RESIZE = 0x31
const TTYD_OUTPUT = 0x30
const TTYD_SET_TITLE = 0x31

/**
 * ttyd (`tty` subprotocol): one command byte, then the payload. The first message is JSON with the
 * size and `AuthToken`, which ttyd compares with base64(`user:password`) of its `-c` option
 */
export class TtydProtocol implements WebSocketProtocol {
    readonly subprotocols = ['tty']

    constructor (private credential: string|null = null) { }

    handshake (columns: number, rows: number): Outgoing[] {
        const authToken = this.credential ? base64(stringToBytes(this.credential)) : ''
        return [stringToBytes(JSON.stringify({ AuthToken: authToken, columns, rows }))]
    }

    encodeInput (data: Uint8Array): Outgoing {
        return concatBytes([Uint8Array.of(TTYD_INPUT), data])
    }

    encodeResize (columns: number, rows: number): Outgoing {
        return concatBytes([Uint8Array.of(TTYD_RESIZE), stringToBytes(JSON.stringify({ columns, rows }))])
    }

    decode (message: string|Uint8Array): Incoming {
        const data = typeof message === 'string' ? stringToBytes(message) : message
        if (data[0] === TTYD_OUTPUT) {
            return { output: data.subarray(1) }
        }
        if (data[0] === TTYD_SET_TITLE) {
            return { title: new TextDecoder().decode(data.subarray(1)) }
        }
        // Preferences and anything newer
        return {}
    }
}

const K8S_STDIN = 0
const K8S_STDOUT = 1
const K8S_STDERR = 2
const K8S_ERROR = 3
const K8S_RESIZE = 4
export const K8S_SUBPROTOCOLS = ['v5.channel.k8s.io', 'v4.channel.k8s.io', 'channel.k8s.io']

/**
 * Kubernetes exec/attach (`channel.k8s.io` and its v4/v5): a stream index byte, then the data.
 * A bearer token rides along as a subprotocol, the only place a browser can put it
 */
export class KubernetesProtocol implements WebSocketProtocol {
    readonly subprotocols: string[]

    constructor (token: string|null = null) {
        this.subprotocols = [...K8S_SUBPROTOCOLS]
        if (token) {
            this.subprotocols.push(`base64url.bearer.authorization.k8s.io.${base64(stringToBytes(token), true)}`)
        }
    }

    handshake (): Outgoing[] {
        return []
    }

    encodeInput (data: Uint8Array): Outgoing {
        return concatBytes([Uint8Array.of(K8S_STDIN), data])
    }

    encodeResize (columns: number, rows: number): Outgoing {
        return concatBytes([Uint8Array.of(K8S_RESIZE), stringToBytes(JSON.stringify({ Width: columns, Height: rows }))])
    }

    decode (message: string|Uint8Array): Incoming {
        // The text-framed `base64.channel.k8s.io` is never offered
        if (typeof message === 'string' || message.length < 2) {
            // A lone index byte opens a channel
            return {}
        }
        const payload = message.subarray(1)
        if (message[0] === K8S_STDOUT || message[0] === K8S_STDERR) {
            return { output: payload }
        }
        if (message[0] === K8S_ERROR) {
            return { status: parseK8sStatus(new TextDecoder().decode(payload)) }
        }
        return {}
    }
}

/** v4+ sends a `metav1.Status`; the original protocol, plain text */
export function parseK8sStatus (text: string): { success: boolean, message: string } {
    try {
        const status = JSON.parse(text)
        if (status?.status === 'Success') {
            return { success: true, message: '' }
        }
        const exitCode = status?.details?.causes?.find((c: any) => c?.reason === 'ExitCode')?.message
        return { success: false, message: exitCode !== undefined ? `exit code ${exitCode}` : String(status?.message ?? text) }
    } catch {
        return { success: false, message: text }
    }
}

export function base64 (data: Uint8Array, url = false): string {
    let binary = ''
    for (const byte of data) {
        binary += String.fromCharCode(byte)
    }
    const encoded = btoa(binary)
    return url ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encoded
}

/** Raw mode: where the saved credential goes */
export type WebSocketAuthPlacement = 'none'|'query'|'subprotocol'|'bearer'|'basic'

/** Thrown for a profile the transport can't carry out; the message is untranslated */
export class WebSocketOptionsError extends Error { }

export interface WebSocketModeOptions {
    auth?: WebSocketAuthPlacement
    /** Query parameter for `auth: 'query'` */
    authParam?: string|null
    inputFrames?: WebSocketInputFrames
}

/** What a mode's credential adds to the upgrade request */
export interface WebSocketUpgrade {
    url: string
    subprotocols: string[]
    headers: [string, string][]
}

export interface WebSocketModeTemplate {
    id: string
    /** Untranslated */
    name: string
    icon: string
    url: string
}

export interface WebSocketMode {
    /** Untranslated, as are the other texts */
    label: string
    hint: string
    credentialLabel: string
    credentialPrompt: string
    credentialHint: string
    /** Shown under the credential when the page transport is used */
    credentialBrowserHint?: string
    template: WebSocketModeTemplate
    usesCredential (options: WebSocketModeOptions): boolean
    /** Adds the credential to the request, where the protocol object doesn't carry it */
    applyAuth (upgrade: WebSocketUpgrade, options: WebSocketModeOptions, credential: string, nativeTransport: boolean): void
    /** Offered subprotocols that carry no credential, so the negotiated one may be shown */
    shownProtocols (protocol: WebSocketProtocol, configured: string[]): string[]
    create (options: { subprotocols?: string[], inputFrames?: WebSocketInputFrames, credential?: string|null }): WebSocketProtocol
}

const basicAuth = (credential: string) => `Basic ${base64(new TextEncoder().encode(credential))}`

export const MODES: Record<WebSocketProtocolMode, WebSocketMode> = {
    raw: {
        label: _('Raw (xterm.js attach)'),
        hint: _('Every message is terminal data; there is no resize message'),
        credentialLabel: _('Token'),
        credentialPrompt: _('Token'),
        credentialHint: _('Kept in the keychain or vault, never in the config'),
        template: { id: 'websocket:template', name: _('WebSocket terminal'), icon: 'nf nf-md-web', url: 'ws://' },
        usesCredential: options => (options.auth ?? 'none') !== 'none',
        applyAuth: (upgrade, options, credential, nativeTransport) => {
            const auth = options.auth ?? 'none'
            if (auth === 'query') {
                upgrade.url = withQueryParam(upgrade.url, options.authParam?.trim() || 'token', credential)
            } else if (auth === 'subprotocol') {
                upgrade.subprotocols.push(credential)
            } else if (auth === 'bearer' || auth === 'basic') {
                if (!nativeTransport) {
                    throw new WebSocketOptionsError(_('An Authorization header needs the desktop app; send the credential in the query string or as a subprotocol instead'))
                }
                upgrade.headers.push(['Authorization', auth === 'bearer' ? `Bearer ${credential}` : basicAuth(credential)])
            }
        },
        shownProtocols: (_protocol, configured) => configured,
        create: options => new RawProtocol(options.subprotocols ?? [], options.inputFrames ?? 'text'),
    },
    ttyd: {
        label: _('ttyd'),
        hint: _('Point it at ttyd\'s /ws endpoint'),
        credentialLabel: _('ttyd credential'),
        credentialPrompt: _('ttyd credential (user:password)'),
        credentialHint: _('For ttyd -c: user:password, kept in the keychain or vault'),
        credentialBrowserHint: _('ttyd also checks the credential as a Basic auth header, which a browser can\'t send: use the desktop app, or a proxy in front of ttyd that does the authentication'),
        template: { id: 'websocket:ttyd-template', name: _('ttyd'), icon: 'nf nf-md-web', url: 'ws://localhost:7681/ws' },
        usesCredential: () => true,
        // ttyd -c checks Basic auth on the upgrade too, which only the native transport can send
        applyAuth: (upgrade, _options, credential, nativeTransport) => {
            if (nativeTransport) {
                upgrade.headers.push(['Authorization', basicAuth(credential)])
            }
        },
        shownProtocols: protocol => protocol.subprotocols,
        create: options => new TtydProtocol(options.credential ?? null),
    },
    k8s: {
        label: _('Kubernetes exec / attach'),
        hint: _('An exec or attach URL of the API server, with tty=true'),
        credentialLabel: _('Token'),
        credentialPrompt: _('Token'),
        credentialHint: _('Kept in the keychain or vault, never in the config'),
        template: {
            id: 'websocket:k8s-template',
            name: _('Kubernetes exec'),
            icon: 'nf nf-md-kubernetes',
            url: 'wss://kubernetes:6443/api/v1/namespaces/default/pods/POD/exec?command=sh&stdin=true&stdout=true&tty=true',
        },
        usesCredential: () => true,
        // The token rides in a subprotocol, which the protocol object adds
        applyAuth: () => undefined,
        shownProtocols: () => [...K8S_SUBPROTOCOLS],
        create: options => new KubernetesProtocol(options.credential ?? null),
    },
}

export function createProtocol (mode: WebSocketProtocolMode, options: {
    subprotocols?: string[]
    inputFrames?: WebSocketInputFrames
    credential?: string|null
}): WebSocketProtocol {
    return (MODES[mode] ?? MODES.raw).create(options)
}
