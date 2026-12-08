/**
 * Boot self-test for the Tauri app, used by docs/migration/notes/core-api.md.
 *
 * Runs only when the process environment has `TABBY_BOOT_PROBE=<file>`: it
 * waits for the Solid app root and the first tab, reads back values the config
 * service loaded from disk, opens a local PTY through the Backend
 * (unprefixed `stream_*` commands), and writes a JSON report to `<file>`.
 * With `TABBY_BOOT_PROBE_QUIT=1` it then quits the app.
 */
import { AppService, Backend, ConfigService, HostAppService, PLUGINS, type Injector } from 'tabby-core'
import { TerminalColorSchemeProvider } from 'tabby-terminal'

export interface BootProbeReport {
    ok: boolean
    platform: string
    configPath: string|null
    configTabsLocation: unknown
    configLanguage: unknown
    rendered: { tabBar: boolean, tabView: boolean, tabs: string[] }
    pty: { output: string, exit: unknown } | { error: string }
    /** Started plugin ids */
    plugins: string[]
    /** Colour schemes from all providers (tabby-community-color-schemes adds ~190) */
    colorSchemes: number
    errors: string[]
}

async function waitFor<T> (fn: () => T|null|undefined|false, timeout = 10000): Promise<T|null> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
        const value = fn()
        if (value) {
            return value
        }
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    return null
}

async function probePty (backend: Backend): Promise<BootProbeReport['pty']> {
    const decoder = new TextDecoder()
    let output = ''
    let exit: unknown = null
    const stream = await backend.streams.openPty({
        command: '/bin/sh',
        args: ['-c', 'echo "pty says $((6 * 7))"'],
        env: { TERM: 'xterm-256color', PATH: '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
    })
    stream.output$.subscribe(chunk => {
        output += decoder.decode(chunk, { stream: true })
        stream.ack(chunk.length)
    })
    stream.events$.subscribe(event => {
        if (event.event === 'exit') {
            exit = event.data
        }
    })
    await Promise.race([
        new Promise<void>(resolve => stream.closed$.subscribe(() => resolve())),
        new Promise<void>(resolve => setTimeout(resolve, 10000)),
    ])
    return { output, exit }
}

export async function runBootProbe (injector: Injector): Promise<void> {
    const backend = injector.get(Backend)
    const env = await backend.system.envVars().catch(() => ({} as Record<string, string>))
    const target = env.TABBY_BOOT_PROBE
    if (!target) {
        return
    }
    const errors: string[] = []
    const config = injector.get(ConfigService)
    const app = injector.get(AppService)

    await waitFor(() => app.tabs.length > 0)
    const tabBar = !!await waitFor(() => document.querySelector('[data-testid="tab-bar"]'))
    const tabView = !!await waitFor(() => document.querySelector('.tab-view'))

    let pty: BootProbeReport['pty']
    try {
        pty = await probePty(backend)
    } catch (error: any) {
        pty = { error: String(error?.message ?? error) }
        errors.push(`pty: ${String(error)}`)
    }

    const report: BootProbeReport = {
        ok: false,
        platform: injector.get(HostAppService).platform,
        configPath: await backend.config.path().catch(() => null),
        configTabsLocation: config.store.appearance.tabsLocation,
        configLanguage: config.store.language,
        rendered: { tabBar, tabView, tabs: app.tabs.map(t => t.title) },
        pty,
        plugins: injector.get(PLUGINS).map(x => x.id),
        colorSchemes: (await Promise.all(injector.getAll(TerminalColorSchemeProvider).map(x => x.getSchemes().catch(() => [])))).flat().length,
        errors,
    }
    report.ok = tabBar && tabView && 'output' in pty && pty.output.includes('pty says 42')
    console.log('Boot probe:', report)
    await backend.fs.writeFile(target, JSON.stringify(report, null, 2))
    if (env.TABBY_BOOT_PROBE_QUIT) {
        injector.get(HostAppService).quit()
    }
}
