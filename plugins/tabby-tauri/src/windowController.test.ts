import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest'
import { Subject, of } from 'rxjs'
import { Platform, setHostInfo, hostInfo } from 'tabby-core'
import { TauriWindowController } from './index'
import { TauriHostWindow } from './services/hostWindow.service'

/** `@tauri-apps/api/core` `invoke` goes through `window.__TAURI_INTERNALS__` */
interface Call { cmd: string, args: any }
let calls: Call[]
let fail: Set<string>
const savedHostInfo = { ...hostInfo }

beforeEach(() => {
    calls = []
    fail = new Set()
    ;(globalThis as any).__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: any) => {
            calls.push({ cmd, args })
            if (fail.has(cmd)) {
                throw new Error(`${cmd} failed`)
            }
            return null
        },
        transformCallback: () => 0,
    }
})

afterEach(() => {
    delete (globalThis as any).__TAURI_INTERNALS__
    setHostInfo(savedHostInfo)
})

const tick = () => new Promise(resolve => setTimeout(resolve, 10))

function controller (platform: Platform, store: any, decorated = true) {
    const config = { ready$: of(true), changed$: new Subject<void>(), store }
    const effects: string[] = []
    const hostWindow = {
        isMainWindow: false,
        windowShown$: new Subject<void>(),
        window: {
            setEffects: async (e: any) => { effects.push(`set:${e.effects.join(',')}`) },
            clearEffects: async () => { effects.push('clear') },
            isDecorated: async () => decorated,
        },
        setDecorated: async (value: boolean) => { effects.push(`decorated:${value}`); return value },
        setOpacity: (o: number) => effects.push(`opacity:${o}`),
        setTrafficLightPosition: () => null,
        setProgressBar: () => null,
    }
    const deps = [
        config,
        { platform },
        hostWindow,
        { dock: () => null },
        { themeChanged$: new Subject() },
        { tabOpened$: new Subject() },
        { update: () => null },
    ]
    new (TauriWindowController as any)(...deps)
    return { config, effects }
}

const appearance = (extra: any = {}) => ({ vibrancy: true, vibrancyType: 'fluent', opacity: 1, colorSchemeMode: 'dark', ...extra })
const shellCalls = () => calls.filter(c => c.cmd.startsWith('window_set_'))

describe('TauriWindowController', () => {
    it('Windows: vibrancy and disableVibrancyWhileDragging go through the app shell', async () => {
        setHostInfo({ platform: 'win32', release: '10.0.22631' })
        const store = { appearance: appearance(), hacks: { disableVibrancyWhileDragging: true }, hotkeys: {} }
        const { config, effects } = controller(Platform.Windows, store)
        await tick()
        expect(shellCalls()).toEqual([
            { cmd: 'window_set_vibrancy', args: { enabled: true, kind: 'fluent' } },
            { cmd: 'window_set_disable_vibrancy_while_dragging', args: { value: true } },
            { cmd: 'window_set_dark_mode', args: { mode: 'dark' } },
        ])
        expect(effects, 'no JS effects on Windows').toEqual(['opacity:1'])

        // An unrelated config change sends nothing again
        calls = []
        config.changed$.next()
        await tick()
        expect(shellCalls()).toEqual([])

        // Turning the hack off (and vibrancy) is forwarded
        store.hacks.disableVibrancyWhileDragging = false
        store.appearance.vibrancy = false
        config.changed$.next()
        await tick()
        expect(shellCalls()).toEqual([
            { cmd: 'window_set_vibrancy', args: { enabled: false, kind: 'fluent' } },
            { cmd: 'window_set_disable_vibrancy_while_dragging', args: { value: false } },
        ])
    })

    it('Windows builds without fluent backgrounds never enable the dragging hack', async () => {
        setHostInfo({ platform: 'win32', release: '10.0.16299' })
        controller(Platform.Windows, { appearance: appearance(), hacks: { disableVibrancyWhileDragging: true }, hotkeys: {} })
        await tick()
        expect(shellCalls().filter(c => c.cmd !== 'window_set_dark_mode')).toEqual([
            { cmd: 'window_set_vibrancy', args: { enabled: true, kind: null } },
            { cmd: 'window_set_disable_vibrancy_while_dragging', args: { value: false } },
        ])
    })

    it('macOS and Linux keep the JS effects; dark mode goes through the app shell', async () => {
        setHostInfo({ platform: 'darwin', release: '24.0.0' })
        const mac = controller(Platform.macOS, { appearance: appearance(), hacks: { disableVibrancyWhileDragging: true }, hotkeys: {} })
        await tick()
        expect(mac.effects).toEqual(['set:underWindowBackground', 'opacity:1'])
        expect(shellCalls()).toEqual([{ cmd: 'window_set_dark_mode', args: { mode: 'dark' } }])

        calls = []
        setHostInfo({ platform: 'linux', release: '6.0' })
        const store = { appearance: appearance({ colorSchemeMode: 'light' }), hacks: {}, hotkeys: {} }
        const linux = controller(Platform.Linux, store)
        await tick()
        expect(linux.effects).toEqual(['clear', 'opacity:1'])
        expect(shellCalls()).toEqual([{ cmd: 'window_set_dark_mode', args: { mode: 'light' } }])
        calls = []
        store.appearance.colorSchemeMode = 'auto'
        linux.config.changed$.next()
        await tick()
        expect(shellCalls()).toEqual([{ cmd: 'window_set_dark_mode', args: { mode: 'auto' } }])
    })
})

describe('TauriWindowController window frame', () => {
    const frameEffects = (effects: string[]) => effects.filter(e => e.startsWith('decorated:'))

    it('adds the OS frame when the window was created without one but the config wants it', async () => {
        // An encrypted config: the app shell could not read `appearance.frame` and built a
        // frameless window
        setHostInfo({ platform: 'win32', release: '10.0.22631' })
        const win = controller(Platform.Windows, { appearance: appearance({ frame: 'native' }), hacks: {}, hotkeys: {} }, false)
        await tick()
        expect(frameEffects(win.effects)).toEqual(['decorated:true'])

        setHostInfo({ platform: 'linux', release: '6.0' })
        const linux = controller(Platform.Linux, { appearance: appearance({ frame: 'native' }), hacks: {}, hotkeys: {} }, false)
        await tick()
        expect(frameEffects(linux.effects)).toEqual(['decorated:true'])
    })

    it('leaves a matching frame, other frame settings and macOS alone', async () => {
        setHostInfo({ platform: 'win32', release: '10.0.22631' })
        const native = controller(Platform.Windows, { appearance: appearance({ frame: 'native' }), hacks: {}, hotkeys: {} }, true)
        const thin = controller(Platform.Windows, { appearance: appearance({ frame: 'thin' }), hacks: {}, hotkeys: {} }, false)
        setHostInfo({ platform: 'darwin', release: '24.0.0' })
        const mac = controller(Platform.macOS, { appearance: appearance({ frame: 'native' }), hacks: {}, hotkeys: {} }, false)
        await tick()
        expect(frameEffects(native.effects)).toEqual([])
        expect(frameEffects(thin.effects)).toEqual([])
        expect(frameEffects(mac.effects)).toEqual([])
    })
})

describe('TauriHostWindow.setDecorated', () => {
    it('changes the frame and reports the resulting state', async () => {
        const self = Object.create(TauriHostWindow.prototype)
        let decorated = false
        self._decorated = false
        self.windowState = { bump: () => null, track: () => null }
        self.window = {
            setDecorations: async (v: boolean) => { decorated = v },
            isDecorated: async () => decorated,
            isMaximized: async () => false,
            isFullscreen: async () => false,
        }
        expect(await self.setDecorated(true)).toBe(true)
        expect(self.decorated).toBe(true)
    })

    it('reports a frameless window if the platform refuses', async () => {
        const self = Object.create(TauriHostWindow.prototype)
        self._decorated = false
        self.windowState = { bump: () => null, track: () => null }
        self.window = {
            setDecorations: async () => { throw new Error('unsupported') },
            isDecorated: async () => false,
            isMaximized: async () => false,
            isFullscreen: async () => false,
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => null)
        expect(await self.setDecorated(true)).toBe(false)
        expect(self.decorated).toBe(false)
        warn.mockRestore()
    })
})

describe('TauriHostWindow.bringToFront', () => {
    function fakeWindow () {
        const log: string[] = []
        const self = Object.create(TauriHostWindow.prototype)
        self.shown = false
        self.windowShown = new Subject<void>()
        self.windowShown.subscribe(() => log.push('shown$'))
        self.window = {
            show: async () => { log.push('show') },
            unminimize: async () => { log.push('unminimize') },
            setFocus: async () => { log.push('setFocus') },
        }
        return { self: self as TauriHostWindow, log }
    }

    it('asks the app shell (restore, show, focus, docked styles)', async () => {
        const { self, log } = fakeWindow()
        self.bringToFront()
        await tick()
        expect(calls.map(c => c.cmd)).toEqual(['window_bring_to_front'])
        expect(log).toEqual(['shown$'])
    })

    it('falls back to the window API if the command fails', async () => {
        fail.add('window_bring_to_front')
        const { self, log } = fakeWindow()
        self.bringToFront()
        await tick()
        expect(log).toEqual(['show', 'unminimize', 'setFocus', 'shown$'])
    })
})

describe('TauriHostWindow.setWindowButtons', () => {
    const rect = (button: string, x: number) => ({ button, x, y: 0.4, width: 40, height: 38 }) as any

    it('sends every owner\'s buttons, rounded, and only when they change', async () => {
        const self = Object.create(TauriHostWindow.prototype)
        self.windowButtons = new Map()
        self.sentWindowButtons = '[]'
        const tabBar = {}
        const dock = {}
        self.setWindowButtons(tabBar, [rect('minimize', 0.6), rect('close', 80)])
        self.setWindowButtons(tabBar, [rect('minimize', 0.6), rect('close', 80)])
        self.setWindowButtons(dock, [rect('maximize', 40)])
        self.setWindowButtons(tabBar, [])
        await tick()
        const sent = calls.filter(c => c.cmd === 'plugin:caption-buttons|set_buttons').map(c => c.args.buttons.map((b: any) => `${b.button}@${b.x},${b.y}`))
        expect(sent).toEqual([
            ['minimize@1,0', 'close@80,0'],
            ['minimize@1,0', 'close@80,0', 'maximize@40,0'],
            ['maximize@40,0'],
        ])
    })
})
