/* eslint-disable @typescript-eslint/no-explicit-any */
import { invoke, Channel } from '@tauri-apps/api/core'

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type InvokeArgs = Record<string, unknown> | Uint8Array | ArrayBuffer

export interface ChannelLike<T> {
    onmessage: (message: T) => void
}

/** `invoke` + `Channel`, swappable so the shims can be tested without a webview. */
export interface Transport {
    invoke: <T>(cmd: string, args?: InvokeArgs, headers?: Record<string, string>) => Promise<T>
    channel: <T>(onmessage: (message: T) => void) => ChannelLike<T>
}

export const tauriTransport: Transport = {
    invoke: <T>(cmd: string, args?: InvokeArgs, headers?: Record<string, string>): Promise<T> =>
        invoke<T>(cmd, args as any, headers ? { headers } : undefined),
    channel: <T>(onmessage: (message: T) => void): ChannelLike<T> => {
        const channel = new Channel<T>()
        channel.onmessage = onmessage
        return channel
    },
}

let current: Transport = tauriTransport

export function setTransport (next: Transport | null): void {
    current = next ?? tauriTransport
}

export function transport (): Transport {
    return current
}

/** `plugin:<plugin>|<command>`: every Rust crate here is a Tauri plugin. */
export function command (plugin: string, name: string): string {
    return `plugin:${plugin}|${name}`
}

/** A `{ kind, message }` error from Rust (CONTRACTS.md §2). */
export class BackendError extends Error {
    code: string

    constructor (public kind: string, message: string) {
        super(message)
        this.name = 'BackendError'
        // Node-style code, as callers of `net` look at `err.code`.
        this.code = kind
    }
}

export function toError (error: unknown): Error {
    if (error instanceof Error) {
        return error
    }
    if (error && typeof error === 'object' && 'message' in error) {
        const e = error as { kind?: string, message: string }
        return new BackendError(e.kind ?? 'unknown', e.message)
    }
    return new Error(String(error))
}

/** Output bytes as a `Uint8Array`, or a `Buffer` view while the Buffer polyfill is around. */
export function wrapBytes (data: ArrayBuffer | Uint8Array | number[]): Uint8Array {
    const bytes = data instanceof Uint8Array ? data : Array.isArray(data) ? Uint8Array.from(data) : new Uint8Array(data)
    // eslint-disable-next-line no-undef
    const B = (globalThis as any).Buffer
    return B ? B.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes
}

export function toBytes (data: string | Uint8Array | ArrayBuffer, encoding?: string): Uint8Array {
    if (typeof data === 'string') {
        if (encoding && !['utf8', 'utf-8'].includes(encoding.toLowerCase())) {
            throw new Error(`Unsupported encoding: ${encoding}`)
        }
        return new TextEncoder().encode(data)
    }
    if (data instanceof Uint8Array) {
        return data
    }
    return new Uint8Array(data)
}
