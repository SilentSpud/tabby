/**
 * Stands in for the Tauri runtime: `window.__TAURI_INTERNALS__` with an `invoke` that the demo
 * answers, the callback registry `Channel`s use, and the event plugin. Not `@tauri-apps/api/mocks`,
 * whose `mockIPC` drops invoke options and so the stream id header of `stream_write`.
 */

export interface InvokeOptions {
    headers?: Record<string, string>|Headers
}

export type CommandHandler = (args: any, options?: InvokeOptions) => unknown

/** A rejected command; the shims read `kind` and `message`, as from Rust's `{ kind, message }` */
export class CommandError extends Error {
    constructor (public kind: string, message: string) {
        super(message)
    }
}

const callbacks = new Map<number, (data: any) => void>()
const channelIndexes = new Map<number, number>()
const listeners = new Map<string, number[]>()
let nextCallback = 1

function internals (): any {
    const w = window as any
    w.__TAURI_INTERNALS__ ??= {}
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= {}
    return w.__TAURI_INTERNALS__
}

/** Delivers `message` on a Tauri `Channel` passed in a command's arguments */
export function sendToChannel (channel: unknown, message: unknown): void {
    const id = typeof channel === 'object' && channel ? (channel as { id?: number }).id : undefined
    if (typeof id !== 'number') {
        return
    }
    const index = channelIndexes.get(id) ?? 0
    channelIndexes.set(id, index + 1)
    callbacks.get(id)?.({ index, message })
}

/** Like the event plugin's `emit`: reaches every `listen()` for `event` */
export function emitEvent (event: string, payload?: unknown): void {
    for (const handler of listeners.get(event) ?? []) {
        callbacks.get(handler)?.({ event, id: handler, payload })
    }
}

export function header (options: InvokeOptions|undefined, name: string): string|undefined {
    const headers = options?.headers
    if (!headers) {
        return undefined
    }
    if (headers instanceof Headers) {
        return headers.get(name) ?? undefined
    }
    return headers[name] ?? Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1]
}

export function installTauriInternals (commands: Record<string, CommandHandler>, label = 'main'): void {
    const tauri = internals()

    const eventPlugin: Record<string, CommandHandler> = {
        'plugin:event|listen': ({ event, handler }) => {
            listeners.set(event, [...listeners.get(event) ?? [], handler])
            return handler
        },
        'plugin:event|unlisten': ({ event, eventId }) => {
            listeners.set(event, (listeners.get(event) ?? []).filter(x => x !== eventId))
        },
        'plugin:event|emit': ({ event, payload }) => emitEvent(event, payload),
        'plugin:event|emit_to': ({ event, payload }) => emitEvent(event, payload),
    }

    tauri.metadata = {
        currentWindow: { label },
        currentWebview: { windowLabel: label, label },
    }
    tauri.transformCallback = (callback?: (data: any) => void, once = false) => {
        const id = nextCallback++
        callbacks.set(id, data => {
            if (once) {
                callbacks.delete(id)
            }
            callback?.(data)
        })
        return id
    }
    tauri.unregisterCallback = (id: number) => {
        callbacks.delete(id)
        channelIndexes.delete(id)
    }
    tauri.runCallback = (id: number, data: unknown) => callbacks.get(id)?.(data)
    tauri.callbacks = callbacks
    tauri.convertFileSrc = (path: string) => path
    tauri.invoke = async (cmd: string, args?: unknown, options?: InvokeOptions) => {
        const handler = eventPlugin[cmd] ?? commands[cmd]
        if (!handler) {
            console.debug('[demo] unhandled command', cmd, args)
            return null
        }
        try {
            return await handler(args ?? {}, options)
        } catch (error) {
            if (error instanceof CommandError) {
                throw error
            }
            const kind = error && typeof error === 'object' && 'kind' in error ? String((error as any).kind) : 'unknown'
            throw new CommandError(kind, String((error as Error|undefined)?.message ?? error))
        }
    }
    ;(window as any).__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener = (event: string, id: number) => {
        listeners.set(event, (listeners.get(event) ?? []).filter(x => x !== id))
        callbacks.delete(id)
    }
}
