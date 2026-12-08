/**
 * Boot self-test for the Tauri app, used by docs/migration/notes/core-api.md.
 *
 * Runs only when the process environment has `TABBY_BOOT_PROBE=<file>`: it
 * waits for the Solid app root and the first tab, reads back values the config
 * service loaded from disk, opens a local PTY through the Backend
 * (unprefixed `stream_*` commands), and writes a JSON report to `<file>`.
 * With `TABBY_BOOT_PROBE_QUIT=1` it then quits the app.
 */
import { AppService, Backend, ConfigService, HostAppService, PLUGINS, SplitTabComponent, TabsService, WelcomeTabComponent, type Injector } from 'tabby-core'
import { probeSettings, settingsTour, type SettingsProbeReport } from './settingsProbe'
import { TerminalColorSchemeProvider } from 'tabby-terminal'

export interface BootProbeReport {
    ok: boolean
    platform: string
    configPath: string|null
    configTabsLocation: unknown
    configLanguage: unknown
    rendered: { tabBar: boolean, tabView: boolean, tabs: string[] }
    /** With TABBY_BOOT_PROBE_UI=1: app root chrome after opening more tabs and a split (ui-core) */
    ui?: Record<string, unknown>
    pty: { output: string, exit: unknown } | { error: string }
    /** Started plugin ids */
    plugins: string[]
    /** Colour schemes from all providers (tabby-community-color-schemes adds ~190) */
    colorSchemes: number
    settings?: SettingsProbeReport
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

    let ui: BootProbeReport['ui']
    if (env.TABBY_BOOT_PROBE_UI) {
        ui = await probeUI(injector).catch(error => {
            errors.push(`ui: ${String(error)}`)
            return undefined
        })
    }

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
        ui,
        settings: await probeSettings(injector),
        errors,
    }
    report.ok = tabBar && tabView && 'output' in pty && pty.output.includes('pty says 42')
    console.log('Boot probe:', report)
    await backend.fs.writeFile(target, JSON.stringify(report, null, 2))
    if (env.TABBY_SETTINGS_PROBE_TOUR) {
        await settingsTour(injector, env.TABBY_SETTINGS_PROBE_TOUR)
    }
    if (env.TABBY_BOOT_PROBE_HOLD) {
        // Time for an external screenshot
        await new Promise(resolve => setTimeout(resolve, parseInt(env.TABBY_BOOT_PROBE_HOLD)))
    }
    if (env.TABBY_BOOT_PROBE_QUIT) {
        injector.get(HostAppService).quit()
    }
}

/** Opens two more tabs, splits the last one, and reports what the app root rendered */
async function probeUI (injector: Injector): Promise<Record<string, unknown>> {
    const app = injector.get(AppService)
    const tabs = injector.get(TabsService)
    app.openNewTab({ type: WelcomeTabComponent })
    app.openNewTab({ type: WelcomeTabComponent })
    const split = app.activeTab as SplitTabComponent
    await waitFor(() => split.getAllTabs().length > 0)
    const first = split.getAllTabs()[0]
    await split.addTab(tabs.create({ type: WelcomeTabComponent }), first, 'r')
    first.setProgress(60)
    await new Promise(resolve => setTimeout(resolve, 500))
    const q = (selector: string) => document.querySelectorAll(selector).length
    return {
        tabHeaders: q('.tab-bar tab-header'),
        activeHeader: document.querySelector('.tab-bar tab-header.active .name')?.textContent ?? null,
        toolbarButtons: q('.tab-bar .btn-tab-bar[data-command-id]'),
        titleBar: q('title-bar'),
        windowControls: q('window-controls'),
        dragRegions: q('[data-tauri-drag-region]'),
        splitPanes: split.getAllTabs().length,
        spanners: q('split-tab-spanner'),
        dropZones: q('split-tab-drop-zone'),
        paneLabels: q('split-tab-pane-label'),
        progressBars: q('tab-header .progressbar'),
    }
}
