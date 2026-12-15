/**
 * Terminal self-test for the Tauri app (docs/migration/notes/ui-terminal.md).
 *
 * Runs only when the process environment has `TABBY_TERMINAL_PROBE=<file>`:
 * opens a local shell tab, types a command and reads the output back from the
 * xterm buffer, resizes the window, splits the pane, closes everything, and
 * writes a JSON report to `<file>`. `TABBY_TERMINAL_PROBE_HOLD=<ms>` keeps the
 * split layout on screen that long (for screenshots), and
 * `TABBY_TERMINAL_PROBE_QUIT=1` quits the app at the end.
 */
import { AppService, Backend, HostAppService, HostWindowService, SplitTabComponent, type Injector } from 'tabby-core'
import { BaseTerminalTabComponent, XTermWebGLFrontend } from 'tabby-terminal'
import { TerminalService, TerminalTabComponent } from 'tabby-local'
import { bufferText, poll, readProbeEnv, sleep, writeJson, type ProbeEnv } from './probeKit'

function layoutOf (tab: BaseTerminalTabComponent<any>): Record<string, unknown> {
    const w = (el?: Element|null) => el ? Math.round(el.getBoundingClientRect().width) : null
    const content = tab.content?.nativeElement
    return {
        host: w(tab.hostElement),
        terminalTab: w(tab.hostElement?.querySelector('.terminal-tab')),
        content: w(content),
        xterm: w(content?.querySelector('.xterm')),
        columns: tab.size?.columns,
        xtermCols: (tab.frontend as any)?.xterm?.cols,
    }
}

function rendererOf (tab: BaseTerminalTabComponent<any>): Record<string, unknown> {
    const frontend = tab.frontend as any
    const content = tab.content?.nativeElement
    return {
        frontendClass: frontend instanceof XTermWebGLFrontend ? 'XTermWebGLFrontend' : frontend?.constructor?.name,
        webglAddonActive: !!frontend?.renderer?.attached,
        canvases: content?.querySelectorAll('canvas').length ?? 0,
        domRows: content?.querySelectorAll('.xterm-rows > div').length ?? 0,
        webgl2Available: !!document.createElement('canvas').getContext('webgl2'),
        ligaturesAddonLoaded: !!frontend?.ligaturesAddon,
        // WebKitGTK has no Local Font Access API; the addon then uses its fallback ligature set
        queryLocalFonts: 'queryLocalFonts' in window,
        fontFamily: frontend?.xterm?.options?.fontFamily,
    }
}

async function typeAndRead (tab: BaseTerminalTabComponent<any>, marker: string): Promise<boolean> {
    tab.sendInput(`echo ${marker}-$((6 * 7))\r`)
    return !!await poll(() => bufferText(tab).includes(`${marker}-42`), 10000)
}

export async function runTerminalProbe (injector: Injector, env?: ProbeEnv): Promise<void> {
    const backend = injector.get(Backend)
    env ??= await readProbeEnv(backend)
    const target = env.TABBY_TERMINAL_PROBE
    if (!target) {
        return
    }
    const report: Record<string, any> = { ok: false, steps: {}, errors: [] }
    const errors: string[] = report.errors
    window.addEventListener('error', e => errors.push(`window error: ${e.message}`))
    window.addEventListener('unhandledrejection', e => errors.push(`unhandled rejection: ${String(e.reason?.message ?? e.reason)}`))
    const app = injector.get(AppService)
    const step = (name: string, value: unknown) => {
        report.steps[name] = value
        console.log('Terminal probe:', name, value)
    }

    try {
        const terminal = injector.get(TerminalService)
        const tab = await terminal.openTab({
            type: 'local',
            name: 'Probe shell',
            options: { command: '/bin/sh', args: [], env: { PS1: 'probe$ ' } },
        } as any)
        if (!(tab instanceof TerminalTabComponent)) {
            throw new Error(`openTab returned ${tab}`)
        }
        step('opened', { title: tab.title, hostTag: tab.hostElement?.tagName.toLowerCase() ?? null })

        step('frontendReady', !!await poll(() => tab.frontendIsReady))
        step('sessionOpen', !!await poll(() => tab.session?.open))
        step('echo', await typeAndRead(tab, 'probe'))
        step('rendererA', rendererOf(tab))
        step('sizeBefore', { ...tab.size })

        // Resize the native window (TauriHostWindowService.setBounds, logical px)
        const hostWindow = injector.get(HostWindowService) as any
        const sizeMid = { ...tab.size }
        await hostWindow.setBounds({ x: 0, y: 0, width: 600, height: 400 })
        const resized = await poll(() => tab.size.columns < sizeMid.columns ? { ...tab.size } : null, 5000)
        step('resize', { sizeMid, sizeAfter: resized ?? { ...tab.size } })
        // stty reports the size the shell sees
        tab.sendInput('stty size\r')
        await sleep(500)
        step('sttySize', bufferText(tab).split('\n').filter(l => /^\d+ \d+$/.test(l.trim())).pop() ?? null)
        await hostWindow.setBounds({ x: 0, y: 0, width: 1000, height: 650 })
        await sleep(1000)

        const split = app.getParentTab(tab)
        if (!(split instanceof SplitTabComponent)) {
            throw new Error('the tab has no split parent')
        }
        const second = await split.splitTab(tab, 'r')
        step('splitCreated', second?.constructor.name ?? null)
        if (second instanceof TerminalTabComponent) {
            split.focus(second)
            await sleep(1500)
            step('layoutAfterSplit', { first: layoutOf(tab), second: layoutOf(second) })
            step('secondFrontendReady', !!await poll(() => second.frontendIsReady))
            step('secondSessionOpen', !!await poll(() => second.session?.open))
            await sleep(500)
            step('secondEcho', await typeAndRead(second, 'second'))
            step('panes', split.getAllTabs().length)
            step('rendererB', rendererOf(second))
        }

        const hold = parseInt(env.TABBY_TERMINAL_PROBE_HOLD ?? '0')
        if (hold) {
            // a marker so an external tool can take a screenshot now
            await writeJson(backend, `${target}.hold`, report)
            await sleep(hold)
        }

        const session = tab.session
        await app.closeTab(split, false)
        await poll(() => !app.tabs.includes(split), 5000)
        await sleep(1000)
        step('closed', { tabsLeft: app.tabs.length, sessionOpen: session?.open ?? null, hostRemoved: !tab.hostElement?.isConnected })

        const s = report.steps
        report.ok = s.frontendReady && s.sessionOpen && s.echo && s.secondEcho && s.panes === 2 &&
            s.resize.sizeAfter.columns < s.resize.sizeMid.columns && s.closed.sessionOpen === false
    } catch (error: any) {
        errors.push(`probe: ${error?.message ?? error}\n${error?.stack ?? ''}`)
    }
    console.log('Terminal probe report:', report)
    await writeJson(backend, target, report)
    if (env.TABBY_TERMINAL_PROBE_QUIT) {
        injector.get(HostAppService).quit()
    }
}
