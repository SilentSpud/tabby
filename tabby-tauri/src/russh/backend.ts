// The IPC boundary of the russh shim: every call into the `tabby-ssh` Tauri plugin goes
// through `call()` / `channel()` here, so tests can swap the backend for a mock.
import { invoke, Channel as TauriChannel } from '@tauri-apps/api/core'

export const PLUGIN = 'tabby-ssh'

/** Request headers naming the target of a raw (binary) write body. */
export const STREAM_ID_HEADER = 'x-stream-id'
export const SFTP_FILE_ID_HEADER = 'x-sftp-file-id'

export interface InvokeOptions {
    headers: Record<string, string>
}

export interface Backend {
    /** `invoke('plugin:tabby-ssh|<command>', ...)` */
    invoke: <T>(command: string, args?: Record<string, unknown> | Uint8Array, options?: InvokeOptions) => Promise<T>
    /** Creates an IPC channel (`@tauri-apps/api/core` `Channel`) to pass as a command argument. */
    channel: <T>(onmessage: (message: T) => void) => unknown
}

const tauriBackend: Backend = {
    invoke: (command, args, options) => invoke(command, args as any, options),
    channel: <T>(onmessage: (message: T) => void) => {
        const ch = new TauriChannel<T>()
        ch.onmessage = onmessage
        return ch
    },
}

let backend: Backend = tauriBackend

/** Replaces the IPC backend (tests); pass nothing to restore the Tauri one. */
export function setBackend (b?: Backend): void {
    backend = b ?? tauriBackend
}

/** Errors from the plugin are `{ kind, message }`; they surface as plain `Error`s (as napi
 *  errors did), so `err.toString()` is `Error: <message>`, with the kind kept on `.kind`. */
export function toError (e: unknown): Error {
    if (e instanceof Error) {
        return e
    }
    if (e && typeof e === 'object' && 'message' in e) {
        const err = new Error(String((e as any).message))
        ;(err as any).kind = (e as any).kind
        return err
    }
    return new Error(String(e))
}

export async function call<T = void> (command: string, args?: Record<string, unknown> | Uint8Array, options?: InvokeOptions): Promise<T> {
    try {
        return await backend.invoke<T>(`plugin:${PLUGIN}|${command}`, args, options)
    } catch (e) {
        throw toError(e)
    }
}

export function channel<T> (onmessage: (message: T) => void): unknown {
    return backend.channel(onmessage)
}

/** Raw IPC payloads arrive as `ArrayBuffer` (or a number array from the JSON fallback). */
export function toBytes (data: ArrayBuffer | ArrayBufferView | number[]): Uint8Array {
    if (data instanceof Uint8Array) {
        return data
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data)
    }
    return Uint8Array.from(data)
}
