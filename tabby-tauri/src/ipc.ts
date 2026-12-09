import { invoke, Channel } from '@tauri-apps/api/core'

/** Minimal shape of a Tauri IPC channel, so tests can substitute their own */
export interface IPCChannel<T = unknown> {
    id: number
    onmessage: (message: T) => void
}

export type IPCChannelConstructor = new <T = unknown>(onmessage?: (message: T) => void) => IPCChannel<T>

export interface InvokeOptionsLike {
    headers: Record<string, string>
}

/** The parts of `@tauri-apps/api/core` the backend uses */
export interface TauriIPC {
    invoke: <T>(cmd: string, args?: Record<string, unknown>|Uint8Array|ArrayBuffer|number[], options?: InvokeOptionsLike) => Promise<T>
    Channel: IPCChannelConstructor
}

/**
 * The `{ kind, message }` of a rejected command (CONTRACTS 2), or null when `error` is not
 * shaped like one. Each shim wraps it in its own error class (`NetError`, russh's plain
 * `Error` with `.kind`, `PluginsError`; `BackendError.from` in tabby-core).
 */
export function ipcErrorFields (error: unknown): { kind: string|undefined, message: string }|null {
    if (error && typeof error === 'object' && 'message' in error) {
        const e = error as { kind?: unknown, message: unknown }
        return { kind: typeof e.kind === 'string' ? e.kind : undefined, message: String(e.message) }
    }
    return null
}

export const tauriIPC: TauriIPC = {
    invoke: (cmd, args, options) => invoke(cmd, args, options),
    Channel: Channel as unknown as IPCChannelConstructor,
}

let current: TauriIPC = tauriIPC

/** The IPC used by the `net` and russh shims, which have no `TauriBackend` to hold one */
export function getIPC (): TauriIPC {
    return current
}

/** Replaces the shims' IPC (tests); pass nothing to restore the Tauri one */
export function setIPC (ipc?: TauriIPC|null): void {
    current = ipc ?? tauriIPC
}
