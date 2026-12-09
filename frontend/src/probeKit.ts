/**
 * Plumbing shared by the real-app probes (`*Probe.ts`): polling, terminal
 * buffer reads, and the process environment that switches each probe on.
 */
import type { Backend } from 'tabby-core'

/** Process environment of the app (`TABBY_*_PROBE*` variables) */
export type ProbeEnv = Record<string, string>

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

type Polled<T> = T|null|undefined|false

/** Polls `fn` every 50 ms until it returns a truthy value; null after `timeout` ms */
export async function poll<T> (fn: () => Polled<T>|Promise<Polled<T>>, timeout = 15000): Promise<T|null> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
        const value = await fn()
        if (value) {
            return value
        }
        await sleep(50)
    }
    return null
}

/** Like [[poll]], but throws `Timed out waiting for <what>` instead of returning null */
export async function waitFor<T> (what: string, fn: () => Polled<T>|Promise<Polled<T>>, timeout = 15000): Promise<T> {
    const value = await poll(fn, timeout)
    if (value === null) {
        throw new Error(`Timed out waiting for ${what}`)
    }
    return value
}

/** Text of an xterm-based terminal tab's active buffer ('' for other frontends) */
export function bufferText (tab: any): string {
    const buffer = tab?.frontend?.xterm?.buffer?.active
    if (!buffer) {
        return ''
    }
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
        lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    }
    return lines.join('\n').trimEnd()
}

/** The app's environment, or an empty one when it cannot be read */
export function readProbeEnv (backend: Backend): Promise<ProbeEnv> {
    return backend.system.envVars().catch(() => ({}))
}

/** Writes `value` as indented JSON (probe reports) */
export async function writeJson (backend: Backend, path: string, value: unknown): Promise<void> {
    await backend.fs.writeFile(path, JSON.stringify(value, null, 2))
}
