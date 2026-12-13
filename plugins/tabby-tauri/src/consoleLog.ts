import { tauriIPC } from './ipc'

/** tauri-plugin-log levels */
const LEVELS = { debug: 2, log: 3, info: 3, warn: 4, error: 5 } as const

function format (arg: unknown): string {
    if (typeof arg === 'string') {
        return arg
    }
    if (arg instanceof Error) {
        // WebKit stacks leave out the message
        const cause = (arg as any).cause ? `\nCaused by: ${format((arg as any).cause)}` : ''
        return `${arg.name}: ${arg.message}\n${arg.stack ?? ''}${cause}`
    }
    try {
        return JSON.stringify(arg)
    } catch {
        return String(arg)
    }
}

let installed = false

/**
 * Copies webview console output to the Rust log (stdout and
 * `<config>/logs/tabby.log`), as Electron's main process did for renderer
 * output. Uncaught errors and rejections are logged too.
 */
export function forwardConsoleToLog (): void {
    if (installed) {
        return
    }
    installed = true
    const send = (level: number, args: unknown[]) => {
        tauriIPC.invoke('plugin:log|log', { level, message: `[webview] ${args.map(format).join(' ')}` }).catch(() => null)
    }
    for (const [name, level] of Object.entries(LEVELS)) {
        const original = (console as any)[name].bind(console)
        ;(console as any)[name] = (...args: unknown[]) => {
            original(...args)
            send(level, args)
        }
    }
    window.addEventListener('error', event => send(LEVELS.error, ['Uncaught', event.error ?? event.message]))
    window.addEventListener('unhandledrejection', event => send(LEVELS.error, ['Unhandled rejection', event.reason]))
}
