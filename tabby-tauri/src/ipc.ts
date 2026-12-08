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

export const tauriIPC: TauriIPC = {
    invoke: (cmd, args, options) => invoke(cmd, args, options),
    Channel: Channel as unknown as IPCChannelConstructor,
}
