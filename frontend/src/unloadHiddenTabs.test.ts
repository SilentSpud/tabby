/**
 * XTermFrontend.unload(): a hidden tab disposes its xterm, buffers output, and comes back with the
 * same screen as a terminal that never unloaded. xterm can't open in jsdom (no 2D canvas), so
 * open() is stubbed and the terminal parses without rendering.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import { Terminal } from '@xterm/xterm'
import { SerializeAddon } from '@xterm/addon-serialize'
import { ConfigService, bootstrapPlugins, type Injector } from 'tabby-core'
import { BOOTSTRAP_DATA } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

let cleanup: (() => void)[] = []

afterEach(() => {
    for (const fn of cleanup.reverse()) {
        fn()
    }
    cleanup = []
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
})

async function boot (): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\nterminal:\n  sixel: false\n')
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{
            provide: BOOTSTRAP_DATA,
            useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' },
        }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    cleanup.push(() => injector.destroy())
    return injector
}

const ESC = '\x1b'

async function attachedFrontend () {
    const injector = await boot()
    vi.spyOn(Terminal.prototype, 'open').mockImplementation(() => undefined)
    if (!('ResizeObserver' in window)) {
        (window as any).ResizeObserver = class { observe () { } disconnect () { } }
        cleanup.push(() => delete (window as any).ResizeObserver)
    }
    const { XTermFrontend } = await import('../../plugins/tabby-terminal/src/frontends/xtermFrontend')
    const frontend = new XTermFrontend(injector)
    cleanup.push(() => frontend.destroy())
    frontend.xterm.resize(60, 12)
    const host = document.createElement('div')
    document.body.append(host)
    await frontend.attach(host, { terminalColorScheme: null } as any)
    const written = (data: string) => frontend.write(data).then(() => new Promise<void>(r => frontend.xterm.write('', r)))
    return { frontend, host, written }
}

/** A terminal that was never unloaded, fed the same output */
async function reference (data: string, cols = 60, rows = 12) {
    const xterm = new Terminal({ cols, rows, scrollback: 25000, allowProposedApi: true })
    const serializer = new SerializeAddon()
    xterm.loadAddon(serializer)
    cleanup.push(() => xterm.dispose())
    await new Promise<void>(r => xterm.write(data, r))
    return xterm
}

/** The full buffer with colors, the modes and the cursor */
function screen (xterm: Terminal) {
    const serializer = new SerializeAddon()
    xterm.loadAddon(serializer)
    const buffer = xterm.buffer.active
    return {
        content: serializer.serialize({ excludeAltBuffer: false }),
        cursor: [buffer.cursorX, buffer.cursorY, buffer.baseY],
        modes: { ...xterm.modes },
        size: [xterm.cols, xterm.rows],
    }
}

const history = Array.from({ length: 300 }, (_, i) => `${ESC}[3${i % 8}mline ${i}${ESC}[0m`).join('\r\n') + '\r\n$ '

describe('XTermFrontend.unload()', () => {
    it('loads again before a live save, so a moved tab gets the real buffer', async () => {
        const { frontend } = await attachedFrontend()
        await frontend.write(history)
        expect(await frontend.unload()).toBe(true)

        await frontend.waitForWrites()
        expect(frontend.isUnloaded).toBe(false)
        const live = frontend.saveState({ live: true })
        const ref = await reference(history)
        const serializer = new SerializeAddon()
        ref.loadAddon(serializer)
        expect(live).toBe(serializer.serialize({ scrollback: ref.options.scrollback }))
    })

    it('restores the screen with output from while it was unloaded', async () => {
        const { frontend, written } = await attachedFrontend()
        await written(history)
        const old = frontend.xterm
        const replaced = vi.fn()
        frontend.xtermReplaced$.subscribe(replaced)

        expect(await frontend.unload()).toBe(true)
        expect(frontend.isUnloaded).toBe(true)

        const hidden = `ls\r\n${ESC}[1mbold${ESC}[0m file\r\n${ESC}[?2004h$ `
        await frontend.write(hidden)
        expect(frontend.supportsBracketedPaste()).toBe(true)
        expect(frontend.saveState()).toContain('bold')

        frontend.reactivate()
        await vi.waitFor(() => expect(frontend.isUnloaded).toBe(false))
        expect(frontend.xterm).not.toBe(old)
        expect(replaced).toHaveBeenCalledWith(frontend.xterm)
        expect(screen(frontend.xterm)).toEqual(screen(await reference(history + hidden)))

        await written('more')
        expect(screen(frontend.xterm)).toEqual(screen(await reference(history + hidden + 'more')))
    })

    it('reports bells and titles once, when the output arrives', async () => {
        const { frontend, written } = await attachedFrontend()
        await written(history)
        const bells = vi.fn()
        const titles: string[] = []
        frontend.bell$.subscribe(bells)
        frontend.title$.subscribe(t => titles.push(t))
        titles.length = 0
        await frontend.unload()

        await frontend.write(`\x07${ESC}]2;hidden title\x07`)
        expect(bells).toHaveBeenCalledTimes(1)
        expect(titles).toEqual(['hidden title'])

        frontend.reactivate()
        await vi.waitFor(() => expect(frontend.isUnloaded).toBe(false))
        expect(bells).toHaveBeenCalledTimes(1)
        expect(titles).toEqual(['hidden title'])
    })

    it('keeps tabs in the alternate screen loaded', async () => {
        const { frontend, written } = await attachedFrontend()
        await written(`${ESC}[?1049hvim`)
        expect(await frontend.unload()).toBe(false)
        expect(frontend.isUnloaded).toBe(false)
    })

    it('keeps output in order when shown again while draining', async () => {
        const { frontend, written } = await attachedFrontend()
        await written('a')
        const unloading = frontend.unload()
        await frontend.write('b')
        frontend.reactivate()
        expect(await unloading).toBe(false)
        await written('c')
        expect(frontend.xterm.buffer.active.getLine(0)!.translateToString(true)).toBe('abc')
    })

    it('follows resizes while unloaded and replays output at each size', async () => {
        const { frontend, host, written } = await attachedFrontend()
        await written(history)
        await frontend.unload()
        const sizes: any[] = []
        frontend.resize$.subscribe(s => sizes.push(s))
        sizes.length = 0
        // jsdom has no layout: supply the cell size FitAddon would measure
        frontend['unloaded']!.geometry = { cellWidth: 10, cellHeight: 20, paddingH: 0, paddingV: 0, scrollbar: 0 }
        host.style.width = '400px'
        host.style.height = '200px'

        await frontend.write('before\r\n')
        frontend['unloader'].resize()
        await frontend.write('x'.repeat(50))
        expect(sizes).toEqual([{ columns: 40, rows: 10 }])

        frontend.reactivate()
        await vi.waitFor(() => expect(frontend.isUnloaded).toBe(false))
        const ref = await reference(history + 'before\r\n')
        ref.resize(40, 10)
        await new Promise<void>(r => ref.write('x'.repeat(50), r))
        expect(screen(frontend.xterm)).toEqual(screen(ref))
    })

    it('loads again to parse output past its buffer, and unloads again later', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        const { frontend, written } = await attachedFrontend()
        await written(history)
        await frontend.unload()
        const chunk = 'y'.repeat(64 * 1024)
        for (let i = 0; i < 40; i++) {
            await frontend.write(chunk)
        }
        await vi.waitFor(() => expect(frontend.isUnloaded).toBe(false))
        expect(frontend.unloadStats.loads).toBe(1)
        await vi.advanceTimersByTimeAsync(31000)
        await vi.waitFor(() => expect(frontend.isUnloaded).toBe(true))
        expect(frontend.unloadStats.unloads).toBe(2)
    })
})
