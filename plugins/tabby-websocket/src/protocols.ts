/**
 * What goes inside the WebSocket messages, per profile mode. Pure, so each mode is tested alone.
 */
import { concatBytes, stringToBytes } from 'tabby-core'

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

export function createProtocol (mode: WebSocketProtocolMode, options: {
    subprotocols?: string[]
    inputFrames?: WebSocketInputFrames
    credential?: string|null
}): WebSocketProtocol {
    if (mode === 'ttyd') {
        return new TtydProtocol(options.credential ?? null)
    }
    if (mode === 'k8s') {
        return new KubernetesProtocol(options.credential ?? null)
    }
    return new RawProtocol(options.subprotocols ?? [], options.inputFrames ?? 'text')
}
