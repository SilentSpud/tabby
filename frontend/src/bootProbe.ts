/**
 * Boot self-test for the Tauri app, used by docs/migration/notes/core-api.md.
 *
 * Runs only when the process environment has `TABBY_BOOT_PROBE=<file>`: it
 * waits for the Solid app root and the first tab, reads back values the config
 * service loaded from disk, opens a local PTY through the Backend
 * (unprefixed `stream_*` commands), and writes a JSON report to `<file>`.
 * With `TABBY_BOOT_PROBE_QUIT=1` it then quits the app.
 *
 * App shell (app-shell notes): `TABBY_BOOT_PROBE_SHELL=1` calls the window/app commands
 * (opacity, traffic lights, dock menu, jump list) and reports their results;
 * `TABBY_BOOT_PROBE_CLI_WAIT=<ms>` waits that long for CLI events (second instances, URLs)
 * and reports every CLI event the window dispatched, the startup one included;
 * `TABBY_BOOT_PROBE_CLI_HIDE=1` hides the window before that wait and reports whether the CLI
 * events raised it again (`window_bring_to_front`);
 * `TABBY_BOOT_PROBE_RELAUNCH=1` relaunches the app once (marker `<file>.relaunched`) before
 * probing, so the report comes from the relaunched process.
 */
import type { Observable } from 'rxjs'
import { AppService, Backend, ConfigService, HostAppService, PLUGINS, SplitTabComponent, TabsService, WelcomeTabComponent, type Injector } from 'tabby-core'
import { probeSettings, settingsTour, type SettingsProbeReport } from './settingsProbe'
import { TerminalColorSchemeProvider } from 'tabby-terminal'
import { poll, readProbeEnv, sleep, writeJson, type ProbeEnv } from './probeKit'

export interface BootProbeReport {
    ok: boolean
    platform: string
    configPath: string|null
    configTabsLocation: unknown
    configLanguage: unknown
    rendered: { tabBar: boolean, tabView: boolean, tabs: string[] }
    /** With TABBY_BOOT_PROBE_UI=1: app root chrome after opening more tabs and a split (ui-core) */
    ui?: Record<string, unknown>
    /** With TABBY_BOOT_PROBE_SHELL=1: result of each app-shell command ('ok' or the error) */
    shell?: Record<string, unknown>
    /** CLI events dispatched by this window (startup argv and later `cli` events) */
    cli?: unknown[]
    /** With TABBY_BOOT_PROBE_SHELL=1: what a PTY running `sleep` reports as its children */
    children?: { hasChildren: boolean, processes: unknown[] } | { error: string }
    /** With TABBY_BOOT_PROBE_CLI_HIDE=1: window state around the CLI wait, and the app commands called */
    raise?: { hiddenBefore: boolean, visibleAfter: boolean, minimizedAfter: boolean, commands: string[] }
    /** With TABBY_BOOT_PROBE_RELAUNCH=1: whether this process is the relaunched one */
    relaunched?: boolean
    pty: { output: string, exit: unknown } | { error: string }
    /** Started plugin ids */
    plugins: string[]
    /** Colour schemes from all providers (tabby-community-color-schemes adds ~190) */
    colorSchemes: number
    settings?: SettingsProbeReport
    errors: string[]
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
        sleep(10000),
    ])
    return { output, exit }
}

export async function runBootProbe (injector: Injector, env?: ProbeEnv): Promise<void> {
    const backend = injector.get(Backend)
    env ??= await readProbeEnv(backend)
    const target = env.TABBY_BOOT_PROBE
    if (!target) {
        return
    }
    const hostApp = injector.get(HostAppService) as HostAppService & { cliEvent$?: Observable<unknown> }
    const cli: unknown[] = []
    hostApp.cliEvent$?.subscribe(event => cli.push(event))

    let relaunched: boolean|undefined
    if (env.TABBY_BOOT_PROBE_RELAUNCH) {
        const marker = `${target}.relaunched`
        relaunched = await backend.fs.exists(marker)
        if (!relaunched) {
            await backend.fs.writeFile(marker, String(Date.now()))
            hostApp.relaunch()
            return
        }
    }

    const errors: string[] = []
    const config = injector.get(ConfigService)
    const app = injector.get(AppService)

    await poll(() => app.tabs.length > 0, 10000)
    const tabBar = !!await poll(() => document.querySelector('[data-testid="tab-bar"]'), 10000)
    const tabView = !!await poll(() => document.querySelector('.tab-view'), 10000)

    let ui: BootProbeReport['ui']
    if (env.TABBY_BOOT_PROBE_UI) {
        ui = await probeUI(injector).catch(error => {
            errors.push(`ui: ${String(error)}`)
            return undefined
        })
    }

    let shell: BootProbeReport['shell']
    let children: BootProbeReport['children']
    if (env.TABBY_BOOT_PROBE_SHELL) {
        shell = await probeShell()
        children = await probeChildren(backend).catch(error => ({ error: String(error?.message ?? error) }))
    }

    let raise: BootProbeReport['raise']
    if (env.TABBY_BOOT_PROBE_CLI_WAIT) {
        const watch = env.TABBY_BOOT_PROBE_CLI_HIDE ? await startRaiseWatch() : null
        await sleep(parseInt(env.TABBY_BOOT_PROBE_CLI_WAIT))
        raise = await watch?.()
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
        shell,
        children,
        cli,
        raise,
        relaunched,
        errors,
    }
    report.ok = tabBar && tabView && 'output' in pty && pty.output.includes('pty says 42')
    console.log('Boot probe:', report)
    await writeJson(backend, target, report)
    if (env.TABBY_SETTINGS_PROBE_TOUR) {
        await settingsTour(injector, env.TABBY_SETTINGS_PROBE_TOUR)
    }
    if (env.TABBY_BOOT_PROBE_HOLD) {
        // Time for an external screenshot
        await sleep(parseInt(env.TABBY_BOOT_PROBE_HOLD))
    }
    if (env.TABBY_BOOT_PROBE_QUIT) {
        hostApp.quit()
    }
}

/** Calls the app-shell commands the platform services use; 'ok' or the error for each */
async function probeShell (): Promise<Record<string, unknown>> {
    const { tauriIPC } = await import('tabby-tauri')
    const calls: [string, Record<string, unknown>][] = [
        ['window_set_opacity', { opacity: 0.8 }],
        ['window_set_opacity', { opacity: 1 }],
        ['window_set_traffic_light_position', { x: 14, y: 11 }],
        ['app_set_dock_menu', { items: [{ id: 'profile-0', label: 'Probe' }, { id: 'new-window', label: 'New Window' }] }],
        ['app_set_jump_list', { categories: [{ name: 'Recent', items: [{ title: 'Probe', args: 'recent 0' }] }, { name: 'Profiles', items: [] }] }],
    ]
    const result: Record<string, unknown> = {}
    for (const [command, args] of calls) {
        const key = command === 'window_set_opacity' ? `${command}(${args.opacity})` : command
        result[key] = await tauriIPC.invoke(command, args).then(() => 'ok', error => ({ error }))
    }
    return result
}

/** A PTY whose shell runs `sleep`: the close prompt's process list (`pty_get_children`) */
async function probeChildren (backend: Backend): Promise<NonNullable<BootProbeReport['children']>> {
    const stream = await backend.streams.openPty({
        command: '/bin/sh',
        args: ['-c', 'sleep 30; true'],
        env: { PATH: '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
    })
    stream.output$.subscribe(chunk => stream.ack(chunk.length))
    try {
        await poll(async () => (await stream.getChildProcesses()).length > 0, 5000)
        return { hasChildren: await stream.hasChildren(), processes: await stream.getChildProcesses() }
    } finally {
        await stream.kill('SIGKILL').catch(() => null)
    }
}

/**
 * Hides the window and records the app commands the page calls, so the report can tell
 * whether a second instance / URL brought it back and through which command
 */
async function startRaiseWatch (): Promise<() => Promise<NonNullable<BootProbeReport['raise']>>> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    const window = getCurrentWindow()
    const internals = (globalThis as any).__TAURI_INTERNALS__
    const commands: string[] = []
    const invoke = internals.invoke.bind(internals)
    internals.invoke = (cmd: string, ...rest: unknown[]) => {
        if (/^(window|app)_/.test(cmd)) {
            commands.push(cmd)
        }
        return invoke(cmd, ...rest)
    }
    await window.hide()
    await sleep(300)
    const hiddenBefore = !await window.isVisible()
    return async () => {
        internals.invoke = invoke
        return {
            hiddenBefore,
            visibleAfter: await window.isVisible(),
            minimizedAfter: await window.isMinimized(),
            commands,
        }
    }
}

/** Opens two more tabs, splits the last one, and reports what the app root rendered */
async function probeUI (injector: Injector): Promise<Record<string, unknown>> {
    const app = injector.get(AppService)
    const tabs = injector.get(TabsService)
    app.openNewTab({ type: WelcomeTabComponent })
    app.openNewTab({ type: WelcomeTabComponent })
    const split = app.activeTab as SplitTabComponent
    await poll(() => split.getAllTabs().length > 0, 10000)
    const first = split.getAllTabs()[0]
    await split.addTab(tabs.create({ type: WelcomeTabComponent }), first, 'r')
    first.setProgress(60)
    await sleep(500)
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
