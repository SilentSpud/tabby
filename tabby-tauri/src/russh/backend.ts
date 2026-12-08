// The IPC boundary of the russh shim: every `ssh_*` / `sftp_*` app command goes through
// `call()` / `channel()` here, over the shared IPC from `../ipc` (swappable in tests).
import { getIPC, InvokeOptionsLike, setIPC, TauriIPC } from '../ipc'

export { STREAM_ID_HEADER } from '../streamClient'
export const SFTP_FILE_ID_HEADER = 'x-sftp-file-id'

export type InvokeOptions = InvokeOptionsLike
export type Backend = TauriIPC

/** Replaces the IPC (tests); pass nothing to restore the Tauri one. Same as `setIPC`. */
export function setBackend (b?: Backend): void {
    setIPC(b)
}

/** Errors from Rust are `{ kind, message }`; they surface as plain `Error`s (as napi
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
        return await getIPC().invoke<T>(command, args, options)
    } catch (e) {
        throw toError(e)
    }
}

export function channel<T> (onmessage: (message: T) => void): unknown {
    return new (getIPC().Channel)<T>(onmessage)
}

/** Raw IPC payloads arrive as `ArrayBuffer` (or a number array from the JSON fallback). */
export { channelBytes as toBytes } from '../streamClient'
