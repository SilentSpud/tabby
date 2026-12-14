/**
 * Real-app ZMODEM check: `sz` and `rz` (lrzsz) over an SSH tab, or a telnet tab on a raw TCP
 * shell (`"telnet": { "host", "port" }` instead of `ssh`, e.g. socat with a pty).
 *
 * Runs only when the process environment has `TABBY_ZMODEM_PROBE=<file>`, a JSON spec:
 *
 * ```json
 * { "report": "/tmp/x/report.json",
 *   "ssh": { "host": "127.0.0.1", "port": 2222, "user": "me", "key": "/tmp/x/id" },
 *   "downloads": ["small.txt", "big.bin"], "downloadDir": "/tmp/x/down",
 *   "upload": "/tmp/x/up.bin", "oversized": "big.bin", "quit": true,
 *   "slow": { "name": "big.bin", "delayMs": 20 } }
 * ```
 *
 * The session prompt is answered by stubbing `showMessageBox` and the native file dialogs are
 * bypassed by passing paths to PlatformService; everything else runs through the SSH tab.
 * `oversized` is downloaded with a 1 MiB `terminal.zmodemMaxDownloadSize`; a download that
 * fails on write is run against the first entry of `downloads`. `slow` downloads with every
 * batch write delayed and samples the ZMODEM buffer and backpressure while it runs.
 */
import { Backend, ConfigService, HostAppService, PlatformService, ProfilesService, type Injector } from 'tabby-core'
import { readProbeEnv, sleep, waitFor, writeJson, type ProbeEnv } from './probeKit'

interface ProbeSpec {
    report: string
    ssh?: { host: string, port: number, user: string, key: string }
    telnet?: { host: string, port: number }
    downloads?: string[]
    downloadDir?: string
    upload?: string
    oversized?: string
    slow?: { name: string, delayMs: number }
    quit?: boolean
}

type Steps = Record<string, unknown>

async function sha256 (data: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Strips SGR sequences so the status lines can be matched */
// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

export async function runZmodemProbe (injector: Injector, env?: ProbeEnv): Promise<void> {
    const backend = injector.get(Backend)
    env ??= await readProbeEnv(backend)
    if (!env.TABBY_ZMODEM_PROBE) {
        return
    }
    const spec: ProbeSpec = JSON.parse(new TextDecoder().decode(await backend.fs.readFile(env.TABBY_ZMODEM_PROBE)))
    const platform = injector.get(PlatformService)
    const config = injector.get(ConfigService)
    const steps: Steps = {}
    const errors: string[] = []
    await waitFor('app ready', () => document.querySelector('.tab-bar, [data-testid="tab-bar"]'), 20000).catch(() => null)

    const originalMessageBox = platform.showMessageBox.bind(platform)
    platform.showMessageBox = async options => /ZMODEM/.test(options.message) ? { response: 0 } : originalMessageBox(options)

    let output = ''
    let tab: any
    // Runs `command` and returns what it printed once a session line matching `until` shows up
    const run = async (command: string, until: RegExp, timeout = 60000): Promise<string> => {
        const start = output.length
        tab.sendInput(command + '\r')
        await waitFor(command, () => until.test(plain(output.slice(start))), timeout)
        await sleep(300)
        return plain(output.slice(start))
    }
    const done = /ZMODEM\s+(Complete|Session failed)/

    try {
        tab = await injector.get(ProfilesService).openNewTabForProfile(spec.telnet ? {
            type: 'telnet',
            name: 'Probe ZMODEM',
            // Raw: the telnet defaults rewrite LF and echo input, which breaks binary transfers
            options: { host: spec.telnet.host, port: spec.telnet.port, inputMode: null, outputMode: null, inputNewlines: null, outputNewlines: null },
        } as any : {
            type: 'ssh',
            name: 'Probe ZMODEM',
            options: {
                host: spec.ssh!.host,
                port: spec.ssh!.port,
                user: spec.ssh!.user,
                auth: 'publicKey',
                privateKeys: [`file://${spec.ssh!.key}`],
                reuseSession: false,
            },
        } as any)
        await waitFor('ssh tab frontend', () => tab.frontend && tab)
        tab.output$.subscribe((s: string) => { output += s })
        // The host key prompt only shows for a host not in knownHosts yet
        await waitFor('ssh session open', () => {
            [...document.querySelectorAll<HTMLButtonElement>('.tabby-modal-footer button')].find(b => /once/i.test(b.textContent ?? ''))?.click()
            return tab.session?.open
        }, 20000)
        await run('echo zm-$((6*7))', /zm-42/)

        const originalStartDownload = platform.startDownload.bind(platform)
        const downloadTo = (name: string) => `${spec.downloadDir}/${name}`

        if (spec.downloads?.length) {
            platform.startDownload = (name, mode, size) => originalStartDownload(name, mode, size, downloadTo(name))
            const text = await run(`sz ${spec.downloads.join(' ')}`, done)
            steps.downloadOutput = text
            const files: Record<string, unknown> = {}
            for (const name of spec.downloads) {
                const data = await backend.fs.readFile(downloadTo(name)).catch(() => null)
                files[name] = data ? { size: data.length, sha256: await sha256(data) } : null
            }
            steps.downloadedFiles = files
            const sums = await run(`sha256sum ${spec.downloads.join(' ')}; echo sums-done`, /sums-done\s*$/m)
            steps.remoteSums = sums
            steps.downloadOk = /Complete/.test(text) && spec.downloads.every(name => {
                const file = files[name] as { sha256: string }|null
                return !!file && sums.includes(file.sha256)
            })

            // A download whose writes fail must not be reported as received
            const name = spec.downloads[0]
            platform.startDownload = async (n, mode, size) => {
                const transfer = (await originalStartDownload(n, mode, size, downloadTo(`fail-${n}`)))!
                transfer.write = () => Promise.reject(new Error('simulated disk full'))
                return transfer
            }
            const failed = await run(`sz ${name}`, done)
            steps.writeFailureOutput = failed
            steps.writeFailureOk = /Session failed/.test(failed) && !/Received/.test(failed)
            platform.startDownload = originalStartDownload
        }

        if (spec.oversized) {
            platform.startDownload = (name, mode, size) => originalStartDownload(name, mode, size, downloadTo(`capped-${name}`))
            config.store.terminal.zmodemMaxDownloadSize = 1
            const text = await run(`sz ${spec.oversized}`, done)
            config.store.terminal.zmodemMaxDownloadSize = 0
            platform.startDownload = originalStartDownload
            steps.oversizedOutput = text
            steps.oversizedOk = !/Received/.test(text)
        }

        if (spec.slow) {
            const { name, delayMs } = spec.slow
            platform.startDownload = async (n, mode, size) => {
                const transfer = (await originalStartDownload(n, mode, size, downloadTo(`slow-${n}`)))!
                const write = transfer.write.bind(transfer)
                transfer.write = async data => { await sleep(delayMs); await write(data) }
                return transfer
            }
            const zmodem = (tab.session.middleware as any).stack.find((m: any) => m.receiveBudget)
            let maxBuffered = 0
            let maxHeap = 0
            let heldMs = 0
            let holds = 0
            let heldSince: number|null = null
            const pressureSub = tab.session.middleware.backpressure$.subscribe((on: boolean) => {
                if (on) {
                    holds++
                    heldSince = Date.now()
                } else if (heldSince !== null) {
                    heldMs += Date.now() - heldSince
                    heldSince = null
                }
            })
            const sampler = setInterval(() => {
                maxBuffered = Math.max(maxBuffered, zmodem?.receiveBudget.used ?? 0)
                maxHeap = Math.max(maxHeap, (performance as any).memory?.usedJSHeapSize ?? 0)
            }, 50)
            const started = Date.now()
            const text = await run(`sz ${name}`, done, 600000)
            clearInterval(sampler)
            pressureSub.unsubscribe()
            platform.startDownload = originalStartDownload
            const data = await backend.fs.readFile(downloadTo(`slow-${name}`)).catch(() => null)
            const sha = data ? await sha256(data) : null
            const sums = await run(`sha256sum ${name}; echo sums-done`, /sums-done\s*$/m)
            steps.slowOutput = text
            steps.slow = { seconds: (Date.now() - started) / 1000, size: data?.length ?? null, sha256: sha, maxBuffered, maxHeap, holds, heldMs }
            steps.slowOk = /Complete/.test(text) && !!sha && sums.includes(sha)
        }

        if (spec.upload) {
            const originalStartUpload = platform.startUpload.bind(platform)
            platform.startUpload = (options?: any) => originalStartUpload(options, [spec.upload!])
            const name = spec.upload.split(/[\\/]/).pop()!
            const text = await run(`rm -f ${name}; rz`, done)
            platform.startUpload = originalStartUpload
            steps.uploadOutput = text
            const local = await sha256(await backend.fs.readFile(spec.upload))
            const sums = await run(`sha256sum ${name}; echo sums-done`, /sums-done\s*$/m)
            steps.uploadOk = /Complete/.test(text) && sums.includes(local)
        }
        await run('echo prompt-alive', /prompt-alive\s*$/m)
        steps.promptAfter = true
    } catch (error: any) {
        errors.push(`${error?.message ?? error} @ ${error?.stack ?? ''}`)
    }
    steps.tail = plain(output).slice(-3000)

    const failed = ['downloadOk', 'writeFailureOk', 'oversizedOk', 'slowOk', 'uploadOk'].filter(k => k in steps && !steps[k])
    const report = { ok: !errors.length && !failed.length, failed, steps, errors }
    console.log('ZMODEM probe:', JSON.stringify(report))
    await writeJson(backend, spec.report, report)
    if (spec.quit) {
        injector.get(HostAppService).quit()
    }
}
