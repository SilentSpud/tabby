/**
 * Runs inside the real app's webview (see `run.sh`): round-trips a PTY and a TCP echo through
 * the real IPC, the shared `StreamClient` and the `net` shim, then writes a JSON report to
 * `$TABBY_E2E_OUT` with `fs_write_file`.
 */
import { tauriIPC } from '../src/ipc'
import { StreamClient, StreamEventMessage } from '../src/streamClient'
import { createConnection } from '../src/net'

const ipc = tauriIPC
const enc = new TextEncoder()
const dec = new TextDecoder()

interface Check { name: string, ok: boolean, detail?: unknown }

function withTimeout<T> (promise: Promise<T>, ms: number, what: string): Promise<T> {
    return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms))])
}

async function pty (): Promise<Check> {
    let output = ''
    const events: StreamEventMessage[] = []
    let closed!: () => void
    const done = new Promise<void>(resolve => closed = resolve)
    const client = new StreamClient(ipc, {
        data: bytes => {
            output += dec.decode(bytes)
            client.ack(bytes.length)
        },
        event: event => {
            events.push(event)
            if (event.event === 'closed') {
                closed()
            }
        },
    })
    const { id } = await ipc.invoke<{ id: number }>('pty_spawn', {
        command: '/bin/sh',
        args: ['-c', 'stty -echo; read x; echo "got:$x"; exit 3'],
        cwd: null,
        env: { TERM: 'xterm' },
        cols: 80,
        rows: 24,
        useConptyDll: false,
        onData: client.dataChannel,
        onEvent: client.eventChannel,
    })
    client.attach(id)
    await new Promise(resolve => setTimeout(resolve, 300))
    // Before the write: the shell exits right after reading the line, and `stream_end` on a
    // stream that is already gone is `closed`/`notFound` instead of `unsupported`
    const end = await client.end().then(() => 'ok', (e: unknown) => (e as { kind?: string }).kind)
    await client.write(enc.encode('hello\r'))
    await withTimeout(done, 10000, 'pty')
    const exit = events.find(e => e.event === 'exit')
    const ok = output.includes('got:hello') && exit?.data?.code === 3 && end === 'unsupported'
    return { name: 'pty', ok, detail: { output, events, end } }
}

async function tcp (port: number): Promise<Check> {
    const payload = new Uint8Array(1024 * 1024)
    for (let i = 0; i < payload.length; i++) {
        payload[i] = (i * 7) % 256
    }
    const socket = createConnection(port, '127.0.0.1')
    const chunks: Uint8Array[] = []
    const order: string[] = []
    let received = 0
    socket.on('data', (chunk: Uint8Array) => {
        chunks.push(new Uint8Array(chunk))
        received += chunk.length
    })
    socket.on('end', () => order.push(`end@${received}`))
    await withTimeout(new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve)
        socket.once('error', reject)
    }), 5000, 'connect')
    for (let i = 0; i < payload.length; i += 64 * 1024) {
        socket.write(payload.subarray(i, i + 64 * 1024))
    }
    socket.end()
    await withTimeout(new Promise<void>(resolve => socket.once('close', () => resolve())), 15000, 'tcp close')
    order.push(`close@${received}`)
    const all = new Uint8Array(received)
    let offset = 0
    for (const c of chunks) {
        all.set(c, offset)
        offset += c.length
    }
    const same = received === payload.length && all.every((b, i) => b === payload[i])
    const ok = same && order[0] === `end@${payload.length}` && order[1] === `close@${payload.length}`
    return { name: 'tcp', ok, detail: { received, order } }
}

async function main (): Promise<void> {
    const env = await ipc.invoke<Record<string, string>>('env_vars', { refresh: false })
    const checks: Check[] = []
    for (const [name, run] of [['pty', pty], ['tcp', () => tcp(Number(env.TABBY_E2E_PORT))]] as const) {
        try {
            checks.push(await run())
        } catch (error) {
            checks.push({ name, ok: false, detail: String(error) })
        }
    }
    const report = enc.encode(JSON.stringify({ ok: checks.every(c => c.ok), checks }, null, 2))
    await ipc.invoke('fs_write_file', report, { headers: { 'x-path': encodeURIComponent(env.TABBY_E2E_OUT) } })
}

main().catch(async error => {
    console.error('e2e failed', error)
    const env = await ipc.invoke<Record<string, string>>('env_vars', { refresh: false })
    const report = enc.encode(JSON.stringify({ ok: false, error: String(error?.stack ?? error) }))
    await ipc.invoke('fs_write_file', report, { headers: { 'x-path': encodeURIComponent(env.TABBY_E2E_OUT) } })
})
