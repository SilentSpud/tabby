/**
 * Performance probe for the Tauri app (docs/migration/sweeps/perf.md).
 *
 * Runs only when the process environment has `TABBY_PERF_PROBE=<file>` and writes a JSON
 * report there:
 *
 * - `startup`: the `tabby:*` performance marks set by entry.tsx (ms since the web view's time
 *   origin, plus `timeOrigin` as epoch ms so a launcher can relate them to process start),
 *   paint entries, and when the first terminal tab showed shell output;
 * - `echo`: keystroke-to-screen latency, from `sendInput` to the echoed byte being parsed by
 *   xterm, for single keys typed into `cat`;
 * - `throughput`: a shell command spewing output (`TABBY_PERF_PROBE_BYTES`, default 16 MB,
 *   plus `seq`) timed until a marker line is parsed, with the longest event-loop stall seen
 *   meanwhile (a 10 ms interval timer; large gaps mean the UI froze) and main-thread time per layer
 *   (`busyMs`, `highlight` being keyword highlighting's scans);
 * - `tabs`: time to open and close `TABBY_PERF_PROBE_TABS` (default 10) local tabs;
 * - `switch`: tab switch latency, from `selectTab()` to the shown terminal's next render plus a
 *   frame, for tabs hidden past the 30 s unload delay (cold) and for ones hidden briefly (warm).
 *
 * - `unload`: memory of hidden tabs before and after `terminal.unloadHiddenTabs` unloads them
 *   (`TABBY_PERF_PROBE_UNLOAD_TABS` tabs, default 8, each with `TABBY_PERF_PROBE_UNLOAD_LINES` lines,
 *   default 20000), whether each comes back with the same screen, and the unload/load times. JS
 *   heap figures need `--enable-precise-memory-info`, and `--js-flags=--expose-gc` for real GCs; the
 *   web view's process memory has to be sampled from outside at the `phases` timestamps (epoch ms).
 *
 * `TABBY_PERF_PROBE_STARTUP_ONLY=1` stops after the startup timings, `TABBY_PERF_PROBE_UNLOAD_ONLY=1` measures only `unload`, `TABBY_PERF_PROBE_SWITCH_ONLY=1`
 * measures only `switch` (the one runtime measurement that works on Windows). `TABBY_PERF_PROBE_QUIT=1` quits the app at the end.
 */
import { AppService, Backend, ConfigService, HostAppService, hostInfo, type Injector } from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'
import { TerminalService, TerminalTabComponent } from 'tabby-local'
import { Terminal } from '@xterm/xterm'
import { Highlighter } from '../../plugins/tabby-terminal/src/features/highlight/highlighter'
import type { ProbeEnv } from './probeKit'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor<T> (fn: () => T|null|undefined|false, timeout = 15000, interval = 5): Promise<T|null> {
    const start = performance.now()
    while (performance.now() - start < timeout) {
        const value = fn()
        if (value) {
            return value
        }
        await sleep(interval)
    }
    return null
}

function lastLines (tab: BaseTerminalTabComponent<any>, count = 5): string {
    const frontend = tab.frontend
    if (!(frontend instanceof XTermFrontend)) {
        return ''
    }
    // The lines up to the cursor (the screen below it is usually empty)
    const buffer = frontend.xterm.buffer.active
    const cursor = buffer.baseY + buffer.cursorY
    const lines: string[] = []
    for (let i = Math.max(0, cursor - count + 1); i <= cursor; i++) {
        lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    }
    return lines.join('\n')
}

/** Resolves on the next xterm `onWriteParsed` whose screen contains `marker` */
function parsed (tab: BaseTerminalTabComponent<any>, marker: string, timeout: number): Promise<number|null> {
    const xterm = (tab.frontend as XTermFrontend).xterm
    return new Promise(resolve => {
        const timer = setTimeout(() => {
            sub.dispose()
            resolve(null)
        }, timeout)
        const sub = xterm.onWriteParsed(() => {
            if (lastLines(tab, 3).includes(marker)) {
                clearTimeout(timer)
                sub.dispose()
                resolve(performance.now())
            }
        })
    })
}

/** Longest gap between ticks of a 10 ms interval while `fn` runs */
async function withStallMonitor<T> (fn: () => Promise<T>): Promise<{ result: T, maxStallMs: number, ticks: number }> {
    let last = performance.now()
    let maxStallMs = 0
    let ticks = 0
    const timer = setInterval(() => {
        const now = performance.now()
        maxStallMs = Math.max(maxStallMs, now - last)
        last = now
        ticks++
    }, 10)
    try {
        const result = await fn()
        return { result, maxStallMs: Math.round(maxStallMs), ticks }
    } finally {
        clearInterval(timer)
    }
}

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null
}
const round = (x: number|null) => x === null ? null : Math.round(x * 10) / 10

async function openShell (terminal: TerminalService, name: string): Promise<TerminalTabComponent> {
    const tab = await terminal.openTab({
        type: 'local',
        name,
        options: hostInfo.platform === 'win32'
            // cmd's prompt codes: $$ is a dollar sign, $S a space
            ? { command: 'cmd.exe', args: ['/k', 'prompt perf$$$S'], env: {} }
            : { command: '/bin/sh', args: [], env: { PS1: 'perf$ ' } },
    } as any)
    if (!(tab instanceof TerminalTabComponent)) {
        throw new Error(`openTab returned ${tab}`)
    }
    await waitFor(() => tab.frontendIsReady && tab.session?.open)
    await waitFor(() => lastLines(tab).includes('perf$'), 10000)
    return tab
}

/** The same output into a bare xterm.js terminal: not opened (parser only), or opened in a 100x30 div (DOM renderer) */
async function measureBareXterm (opened: boolean, text: string, repeat: number): Promise<Record<string, unknown>> {
    const xterm = new Terminal({ cols: 100, rows: 30, scrollback: 1000, allowProposedApi: true })
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:0;top:0;width:800px;height:500px;z-index:9999'
    if (opened) {
        document.body.append(host)
        xterm.open(host)
    }
    const start = performance.now()
    for (let i = 0; i < repeat; i++) {
        xterm.write(text)
        if (i % 16 === 15) {
            await sleep(0)
        }
    }
    await new Promise<void>(resolve => xterm.write('', resolve))
    const seconds = (performance.now() - start) / 1000
    xterm.dispose()
    host.remove()
    return { layer: opened ? 'bare-dom' : 'bare-headless', mbPerSec: round(text.length * repeat / 1024 / 1024 / seconds) }
}

/** Synthetic output written at one layer of the output path, bypassing the ones below it */
async function measureLayer (tab: TerminalTabComponent, layer: 'xterm'|'tab'|'session', text: string, repeat: number): Promise<Record<string, unknown>> {
    const xterm = (tab.frontend as XTermFrontend).xterm
    const bytes = new TextEncoder().encode(text)
    const start = performance.now()
    const { maxStallMs } = await withStallMonitor(async () => {
        for (let i = 0; i < repeat; i++) {
            if (layer === 'xterm') {
                xterm.write(text)
            } else if (layer === 'tab') {
                tab.write(text)
            } else {
                (tab.session as any).emitOutput(bytes)
            }
            // let the event loop breathe like IPC messages would
            if (i % 16 === 15) {
                await sleep(0)
            }
        }
        await new Promise<void>(resolve => xterm.write('', resolve))
        await tab.write('')
        await new Promise<void>(resolve => xterm.write('', resolve))
    })
    const seconds = (performance.now() - start) / 1000
    return { layer, bytes: bytes.length * repeat, ms: Math.round(seconds * 1000), mbPerSec: round(bytes.length * repeat / 1024 / 1024 / seconds), maxStallMs }
}

async function measureEcho (tab: TerminalTabComponent, samples: number): Promise<Record<string, unknown>> {
    const xterm = (tab.frontend as XTermFrontend).xterm
    tab.sendInput('cat > /dev/null\r')
    await sleep(500)
    const latencies: number[] = []
    for (let i = 0; i < samples; i++) {
        const sent = performance.now()
        const done = new Promise<number>(resolve => {
            const sub = xterm.onWriteParsed(() => {
                sub.dispose()
                resolve(performance.now())
            })
        })
        tab.sendInput('x')
        const at = await Promise.race([done, sleep(2000).then(() => null)])
        if (at !== null) {
            latencies.push(at - sent)
        }
        await sleep(50)
    }
    tab.sendInput('\x03')
    await sleep(300)
    return {
        samples: latencies.length,
        medianMs: round(median(latencies)),
        maxMs: round(Math.max(...latencies)),
        minMs: round(Math.min(...latencies)),
    }
}

/**
 * Main-thread time spent in a few methods while `fn` runs (xterm parsing, xterm rendering,
 * the session's middleware and everything it calls synchronously)
 */
async function withProfile<T> (tab: TerminalTabComponent, fn: () => Promise<T>): Promise<{ result: T, busyMs: Record<string, number> }> {
    const busy: Record<string, number> = {}
    const restore: (() => void)[] = []
    const wrap = (obj: any, method: string, bucket: string) => {
        if (!obj || typeof obj[method] !== 'function') {
            return
        }
        const original = obj[method]
        const hadOwn = Object.prototype.hasOwnProperty.call(obj, method)
        let depth = 0
        obj[method] = function (...args: any[]) {
            if (depth++) {
                try {
                    return original.apply(this, args)
                } finally {
                    depth--
                }
            }
            const t = performance.now()
            try {
                return original.apply(this, args)
            } finally {
                depth--
                busy[bucket] = (busy[bucket] ?? 0) + performance.now() - t
            }
        }
        restore.push(() => hadOwn ? obj[method] = original : delete obj[method])
    }
    const core = (tab.frontend as any)?.xtermCore
    wrap(core?._writeBuffer, '_innerWrite', 'xtermParse')
    wrap(core?._renderService, '_renderRows', 'xtermRender')
    wrap(tab.session, 'emitOutput', 'sessionEmit')
    wrap(Highlighter.prototype, 'pump', 'highlight')
    try {
        const result = await fn()
        return { result, busyMs: Object.fromEntries(Object.entries(busy).map(([k, v]) => [k, Math.round(v)])) }
    } finally {
        restore.forEach(r => r())
    }
}

async function measureSpew (tab: TerminalTabComponent, label: string, command: string, bytes: number, timeout: number): Promise<Record<string, unknown>> {
    const marker = `PERF-DONE-${label}`
    // printf splits the marker so the echoed command line doesn't match
    const done = parsed(tab, marker, timeout)
    const start = performance.now()
    const { result: { result: end, maxStallMs, ticks }, busyMs } = await withProfile(tab, () => withStallMonitor(async () => {
        tab.sendInput(`${command}; printf 'PERF-DONE-%s\\n' ${label}\r`)
        return done
    }))
    if (end === null) {
        return { label, ok: false, timeoutMs: timeout, maxStallMs }
    }
    const seconds = (end - start) / 1000
    return {
        label,
        ok: true,
        bytes,
        ms: Math.round(end - start),
        mbPerSec: round(bytes / 1024 / 1024 / seconds),
        maxStallMs,
        ticksPerSec: Math.round(ticks / seconds),
        busyMs,
    }
}

/** Echo latency, throughput, per-layer throughput and tab open/close times */
async function measureRuntime (injector: Injector, env: ProbeEnv, tab: TerminalTabComponent, report: Record<string, any>): Promise<void> {
    const app = injector.get(AppService)
    const terminal = injector.get(TerminalService)
    report.echo = await measureEcho(tab, parseInt(env.TABBY_PERF_PROBE_ECHO ?? '30'))

    const bytes = parseInt(env.TABBY_PERF_PROBE_BYTES ?? String(16 * 1024 * 1024))
    report.throughput = []
    // ~6.9 MB of short lines, then raw text without line feeds handling cost, then long lines
    report.throughput.push(await measureSpew(tab, 'seq', 'seq 1 1000000', 6888896, 120000))
    report.throughput.push(await measureSpew(tab, 'yes', `yes | head -c ${bytes}`, bytes, 300000))
    report.throughput.push(await measureSpew(tab, 'base64', `head -c ${bytes / 4 * 3} /dev/zero | base64 -w 0; echo`, bytes, 300000))

    // The same 'y\n' output fed in above the PTY/IPC, layer by layer
    const chunk = 'y\r\n'.repeat(64 * 1024 / 3)
    const repeat = Math.round(parseInt(env.TABBY_PERF_PROBE_LAYER_BYTES ?? String(16 * 1024 * 1024)) / chunk.length)
    report.layers = []
    report.layers.push(await measureBareXterm(false, chunk, repeat))
    report.layers.push(await measureBareXterm(true, chunk, repeat))
    for (const layer of ['xterm', 'tab', 'session'] as const) {
        report.layers.push(await measureLayer(tab, layer, chunk, repeat))
    }

    const tabCount = parseInt(env.TABBY_PERF_PROBE_TABS ?? '10')
    const openStart = performance.now()
    const tabs: TerminalTabComponent[] = []
    for (let i = 0; i < tabCount; i++) {
        tabs.push(await openShell(terminal, `perf-${i}`))
    }
    const openMs = performance.now() - openStart
    const closeStart = performance.now()
    for (const t of tabs) {
        await app.closeTab(app.getParentTab(t) ?? t, false)
    }
    await waitFor(() => app.tabs.length <= 1, 10000)
    const closeMs = performance.now() - closeStart

    // Leak check: are closed tabs, their sessions and xterm instances garbage collected?
    // There is no gc() in WebKit, so allocate garbage until the collector has run a while.
    const refs: [string, WeakRef<object>][] = []
    for (const t of tabs) {
        refs.push(['tab', new WeakRef(t)])
        if (t.session) {
            refs.push(['session', new WeakRef(t.session)])
        }
        const xterm = (t.frontend as any)?.xterm
        if (xterm) {
            refs.push(['xterm', new WeakRef(xterm)])
        }
        // Control: an object nothing refers to, to tell "not collected" from "GC didn't run"
        refs.push(['control', new WeakRef({ name: t.title })])
    }
    tabs.length = 0
    const alive = () => {
        const counts: Record<string, number> = {}
        for (const [kind, ref] of refs) {
            counts[kind] = (counts[kind] ?? 0) + (ref.deref() ? 1 : 0)
        }
        return counts
    }
    for (let round = 0; round < 30 && Object.values(alive()).some(x => x > 0); round++) {
        let junk: unknown[] = []
        for (let i = 0; i < 200000; i++) {
            junk.push({ i, s: `x${i}` })
        }
        // Large buffers push JavaScriptCore into full collections
        for (let i = 0; i < 8; i++) {
            junk.push(new Uint8Array(16 * 1024 * 1024).fill(round))
        }
        junk = []
        await sleep(200)
    }
    report.tabs = {
        count: tabCount,
        openMsPerTab: round(openMs / tabCount),
        closeMsPerTab: round(closeMs / tabCount),
        aliveAfterClose: alive(),
    }
}

/** ms from `selectTab()` to the shown terminal's next render, plus the frame that presents it */
async function timeSwitch (app: AppService, tab: TerminalTabComponent): Promise<number|null> {
    const xterm = (tab.frontend as XTermFrontend).xterm
    const start = performance.now()
    const rendered = new Promise<number|null>(resolve => {
        const timer = setTimeout(() => {
            sub.dispose()
            resolve(null)
        }, 3000)
        const sub = xterm.onRender(() => {
            clearTimeout(timer)
            sub.dispose()
            requestAnimationFrame(() => resolve(performance.now() - start))
        })
    })
    app.selectTab(app.getParentTab(tab) ?? tab)
    return rendered
}

async function measureSwitch (injector: Injector, env: ProbeEnv): Promise<Record<string, unknown>> {
    const app = injector.get(AppService)
    const terminal = injector.get(TerminalService)
    const count = parseInt(env.TABBY_PERF_PROBE_SWITCH_TABS ?? '6')
    const rounds = parseInt(env.TABBY_PERF_PROBE_SWITCH_ROUNDS ?? '3')
    const tabs: TerminalTabComponent[] = []
    for (let i = 0; i < count; i++) {
        tabs.push(await openShell(terminal, `switch-${i}`))
    }
    const withRenderer = () => tabs.filter(t => !!(t.frontend as any)?.renderer?.attached).length
    const cold: number[] = []
    const warm: number[] = []
    let timeouts = 0
    let hiddenWithRendererBeforeCold = 0
    for (let r = 0; r < rounds; r++) {
        // Past baseTerminalTab's 30 s INACTIVE_TAB_UNLOAD_DELAY every hidden tab is "cold"
        await sleep(32000)
        hiddenWithRendererBeforeCold = Math.max(hiddenWithRendererBeforeCold, withRenderer() - 1)
        for (const set of [cold, warm]) {
            for (const t of tabs) {
                if (app.activeTab === (app.getParentTab(t) ?? t)) {
                    continue
                }
                const ms = await timeSwitch(app, t)
                if (ms === null) {
                    timeouts++
                } else {
                    set.push(ms)
                }
                await sleep(250)
            }
        }
    }
    const result = {
        tabs: count,
        rounds,
        coldMedianMs: round(median(cold)),
        coldMaxMs: round(cold.length ? Math.max(...cold) : null),
        warmMedianMs: round(median(warm)),
        warmMaxMs: round(warm.length ? Math.max(...warm) : null),
        timeouts,
        hiddenWithRendererBeforeCold,
        withRendererAtEnd: withRenderer(),
    }
    for (const t of tabs) {
        await app.closeTab(app.getParentTab(t) ?? t, false)
    }
    return result
}

/** The whole buffer as text, with the cursor: what a restored tab must show again */
function fingerprint (tab: BaseTerminalTabComponent<any>): string {
    const xterm = (tab.frontend as XTermFrontend).xterm
    const buffer = xterm.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
        lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    }
    return `${buffer.type} ${xterm.cols}x${xterm.rows} ${buffer.cursorX},${buffer.cursorY},${buffer.baseY},${buffer.viewportY}\n${lines.join('\n')}`
}

async function heap (): Promise<number|null> {
    const gc = (window as any).gc
    for (let i = 0; i < 3; i++) {
        gc?.()
        await sleep(300)
    }
    const used = (performance as any).memory?.usedJSHeapSize
    return used === undefined ? null : Math.round(used / 1024 / 1024 * 10) / 10
}

async function measureUnload (injector: Injector, env: ProbeEnv): Promise<Record<string, unknown>> {
    const app = injector.get(AppService)
    const terminal = injector.get(TerminalService)
    const config = injector.get(ConfigService)
    const count = parseInt(env.TABBY_PERF_PROBE_UNLOAD_TABS ?? '8')
    const lineCount = parseInt(env.TABBY_PERF_PROBE_UNLOAD_LINES ?? '20000')
    const settle = parseInt(env.TABBY_PERF_PROBE_UNLOAD_SETTLE ?? '10000')
    // Off while filling, which takes longer than the unload delay
    config.store.terminal.unloadHiddenTabs = false

    const phases: Record<string, number> = {}
    const heapMb: Record<string, number|null> = {}
    /** Holds still so that an outside sampler sees a steady process */
    const phase = async (name: string) => {
        heapMb[name] = await heap()
        phases[name] = Date.now()
        await sleep(settle)
    }

    await phase('baseline')
    const tabs: TerminalTabComponent[] = []
    for (let i = 0; i < count; i++) {
        const tab = await openShell(terminal, `unload-${i}`)
        let text = ''
        for (let n = 0; n < lineCount; n++) {
            text += `\x1b[3${n % 8}m${String(n).padStart(6)}\x1b[0m ${'lorem ipsum dolor sit amet '.repeat(3)}\r\n`
            if (text.length > 256 * 1024) {
                await tab.write(text)
                text = ''
            }
        }
        await tab.write(text + `tab ${i} filled\r\n`)
        tabs.push(tab)
    }
    const blank = await openShell(terminal, 'unload-front')
    config.store.terminal.unloadHiddenTabs = true
    // Shown and hidden again, so all unload together 30 s from now
    for (const t of tabs) {
        app.selectTab(t)
        await sleep(200)
    }
    app.selectTab(blank)
    await sleep(500)
    const before = tabs.map(fingerprint)
    const oldXterms = tabs.map(t => new WeakRef((t.frontend as XTermFrontend).xterm))
    const unloaded = () => tabs.filter(t => (t.frontend as XTermFrontend).isUnloaded).length
    await phase('hiddenLoaded')

    // Past baseTerminalTab's 30 s unload delay
    await waitFor(() => unloaded() === count, 45000, 250)
    const unloadedCount = unloaded()
    const stats = () => tabs.map(t => ({ ...(t.frontend as XTermFrontend).unloadStats }))
    const unloadStats = stats()
    await phase('hiddenUnloaded')
    // Collected unless something still holds the disposed terminals (and their buffers)
    const disposedAlive = oldXterms.filter(r => r.deref()).length

    const restored: boolean[] = []
    const mismatches: string[] = []
    for (const [i, t] of tabs.entries()) {
        app.selectTab(t)
        await waitFor(() => !(t.frontend as XTermFrontend).isUnloaded, 10000)
        await sleep(300)
        const after = fingerprint(t)
        restored.push(after === before[i])
        if (after !== before[i]) {
            const a = before[i].split('\n')
            const b = after.split('\n')
            const line = a.findIndex((x, n) => x !== b[n])
            mismatches.push(`tab ${i} line ${line}/${a.length}/${b.length}: ${JSON.stringify(a[line]?.slice(0, 60))} -> ${JSON.stringify(b[line]?.slice(0, 60))}`)
        }
    }
    const loadStats = stats()
    app.selectTab(blank)
    await phase('allShownOnce')

    // Output while unloaded is buffered and replayed
    await waitFor(() => unloaded() === count, 45000, 250)
    for (const [i, t] of tabs.entries()) {
        await t.write(`\x1b[1mwhile hidden ${i}\x1b[0m\r\n`.repeat(1000))
    }
    await phase('unloadedWithPending')
    const pendingShown: boolean[] = []
    for (const [i, t] of tabs.entries()) {
        app.selectTab(t)
        await waitFor(() => !(t.frontend as XTermFrontend).isUnloaded, 10000)
        pendingShown.push(fingerprint(t).includes(`while hidden ${i}`))
    }

    for (const t of [...tabs, blank]) {
        await app.closeTab(app.getParentTab(t) ?? t, false)
    }
    const ms = (values: number[]) => ({ median: round(median(values)), max: round(Math.max(...values)) })
    return {
        tabs: count,
        gc: typeof (window as any).gc === 'function',
        lines: lineCount,
        unloaded: unloadedCount,
        restoredExactly: restored.filter(x => x).length,
        mismatches,
        disposedAlive,
        pendingShown: pendingShown.filter(x => x).length,
        heapMb,
        phases,
        unloadMs: ms(unloadStats.map(s => s.lastUnloadMs)),
        loadMs: ms(loadStats.map(s => s.lastLoadMs)),
        snapshotMb: ms(unloadStats.map(s => s.snapshotSize / 1024 / 1024)),
    }
}

export async function runPerfProbe (injector: Injector, env: ProbeEnv): Promise<void> {
    const backend = injector.get(Backend)
    const target = env.TABBY_PERF_PROBE
    if (!target) {
        return
    }
    const report: Record<string, any> = { ok: false, errors: [] }
    const errors: string[] = report.errors
    window.addEventListener('error', e => errors.push(`window error: ${e.message}`))
    window.addEventListener('unhandledrejection', e => errors.push(`unhandled rejection: ${String(e.reason?.message ?? e.reason)}`))

    try {
        report.startup = {
            timeOrigin: performance.timeOrigin,
            marks: Object.fromEntries(performance.getEntriesByType('mark')
                .filter(m => m.name.startsWith('tabby:'))
                .map(m => [m.name, Math.round(m.startTime)])),
            paint: Object.fromEntries(performance.getEntriesByType('paint').map(p => [p.name, Math.round(p.startTime)])),
            resources: performance.getEntriesByType('resource').length,
        }

        const terminal = injector.get(TerminalService)
        const tab = await openShell(terminal, 'perf')
        report.startup.firstShellPromptMs = Math.round(performance.now())

        if (env.TABBY_PERF_PROBE_STARTUP_ONLY) {
            report.ok = true
        } else if (env.TABBY_PERF_PROBE_UNLOAD_ONLY) {
            report.unload = await measureUnload(injector, env)
            report.ok = report.unload.restoredExactly === report.unload.tabs
        } else if (env.TABBY_PERF_PROBE_SWITCH_ONLY) {
            report.switch = await measureSwitch(injector, env)
            report.ok = report.switch.timeouts === 0
        } else {
            await measureRuntime(injector, env, tab, report)
            report.switch = await measureSwitch(injector, env)
            report.ok = report.throughput.every((x: any) => x.ok) && report.echo.samples > 0
        }
    } catch (error: any) {
        errors.push(`probe: ${error?.message ?? error}\n${error?.stack ?? ''}`)
    }
    console.log('Perf probe report:', report)
    await backend.fs.writeFile(target, JSON.stringify(report, null, 2))
    if (env.TABBY_PERF_PROBE_QUIT) {
        injector.get(HostAppService).quit()
    }
}
