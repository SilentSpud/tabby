/**
 * XTermWebGLFrontend's WebGL renderer lifecycle: hidden tabs release their GPU context, lost
 * contexts are recovered within a sliding budget, and only on screen. jsdom has no WebGL, so
 * the addon is a fake that adds one canvas with a fake context, loaded into a stand-in terminal
 * (xterm itself can't open without a 2D canvas either).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import { ConfigService, bootstrapPlugins, type Injector } from 'tabby-core'
import { BOOTSTRAP_DATA } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

const fake = vi.hoisted(() => ({ addons: [] as any[] }))

vi.mock('@xterm/addon-webgl', () => ({
    WebglAddon: class {
        disposed = false
        canvas!: HTMLCanvasElement
        gl = { lost: false, isContextLost: () => this.gl.lost, getExtension: (name: string) => name === 'WEBGL_lose_context' ? this.ext : null }
        ext = { loseContext: () => this.lose() }
        private listeners: (() => void)[] = []
        onContextLoss (cb: () => void) {
            this.listeners.push(cb)
            return { dispose: () => null }
        }
        activate (terminal: any) {
            this.canvas = document.createElement('canvas')
            this.canvas.width = 800
            this.canvas.height = 600
            this.canvas.getContext = ((kind: string) => kind === 'webgl2' ? this.gl : null) as any
            // A 2D layer like the addon's link layer, which must be left alone
            const layer = document.createElement('canvas')
            layer.classList.add('xterm-link-layer')
            layer.getContext = (() => { throw new Error('getContext on a 2D layer') }) as any
            terminal.element.append(this.canvas, layer)
            fake.addons.push(this)
        }
        /** The GPU dropping the context; like the real addon, it reports even once disposed */
        lose () {
            this.gl.lost = true
            this.listeners.forEach(cb => cb())
        }
        dispose () {
            this.disposed = true
            this.canvas.remove()
        }
        clearTextureAtlas () { }
    },
}))

let cleanup: (() => void)[] = []

afterEach(() => {
    for (const fn of cleanup.reverse()) {
        fn()
    }
    cleanup = []
    fake.addons = []
    vi.restoreAllMocks()
    document.body.innerHTML = ''
})

async function boot (): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\n')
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

/**
 * A WebGL frontend opened in a host that is on screen until `park()` moves it off. With
 * `attached: false` it is created but not yet attached, as a new tab is when first activated.
 */
async function webglFrontend ({ attached = true } = {}) {
    const injector = await boot()
    const { XTermWebGLFrontend } = await import('../../plugins/tabby-terminal/src/frontends/xtermFrontend')
    const frontend = new XTermWebGLFrontend(injector)
    cleanup.push(() => frontend.destroy())
    const host = document.createElement('div')
    document.body.append(host)
    let left = 0
    Object.defineProperty(host, 'offsetParent', { get: () => document.body })
    host.getBoundingClientRect = () => ({ left, top: 0, right: left + 800, bottom: 600, width: 800, height: 600 }) as DOMRect
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    frontend.xterm.dispose()
    const terminal = {
        element: host,
        loadAddon: (addon: any) => addon.activate(terminal),
        dispose: () => null,
    }
    const redraw = vi.fn()
    Object.assign(frontend, { xterm: terminal, redraw })
    const attach = () => {
        Object.assign(frontend, { element: host, opened: true })
        frontend['renderer'].attach()
    }
    if (attached) {
        attach()
    }
    return {
        attach,
        frontend,
        redraw,
        addon: () => fake.addons[fake.addons.length - 1],
        live: () => frontend['renderer'].attached,
        // Hidden tabs are parked at left: -1000%, still with an offsetParent
        park: () => { left = -8000 },
        show: () => { left = 0 },
    }
}

describe('XTermWebGLFrontend renderer lifecycle', () => {
    it('releases the GPU context of a hidden tab and recreates it on show', async () => {
        const { frontend, addon, live } = await webglFrontend()
        const first = addon()
        frontend.deactivate()
        expect(live()).toBe(false)
        expect(first.disposed).toBe(true)
        expect(first.gl.lost).toBe(true)
        expect([first.canvas.width, first.canvas.height]).toEqual([0, 0])
        // Our own loseContext() must not be taken for a GPU loss
        expect(frontend['renderer'].recoveryPending).toBe(false)

        frontend.reactivate()
        expect(live()).toBe(true)
        expect(addon()).not.toBe(first)
    })

    it('spends no recovery budget on hide and show', async () => {
        const { frontend, addon, live } = await webglFrontend()
        for (let i = 0; i < 10; i++) {
            frontend.deactivate()
            frontend.reactivate()
        }
        for (let i = 0; i < 3; i++) {
            addon().lose()
            expect(live()).toBe(true)
        }
    })

    it('falls back to the DOM renderer after 3 losses and re-arms 10 minutes later', async () => {
        let now = 1_000_000
        vi.spyOn(Date, 'now').mockImplementation(() => now)
        const { frontend, addon, live } = await webglFrontend()
        for (let i = 0; i < 3; i++) {
            addon().lose()
            expect(live()).toBe(true)
        }
        addon().lose()
        expect(live()).toBe(false)
        frontend.reactivate()
        expect(live()).toBe(false)

        now += 10 * 60 * 1000 + 1
        frontend.reactivate()
        expect(live()).toBe(true)
    })

    it('defers recovery of an off-screen pane until it is shown', async () => {
        const { frontend, addon, live, park, show } = await webglFrontend()
        park()
        addon().lose()
        expect(live()).toBe(false)
        expect(fake.addons).toHaveLength(1)
        frontend.reactivate()
        expect(live()).toBe(false)
        show()
        frontend.reactivate()
        expect(live()).toBe(true)
    })

    it('loses the context on destroy', async () => {
        const { frontend, addon } = await webglFrontend()
        const last = addon()
        frontend.destroy()
        expect(last.disposed).toBe(true)
        expect(last.gl.lost).toBe(true)
    })

    it('leaves a released or DOM-rendered pane alone on deactivate', async () => {
        const { frontend, live } = await webglFrontend()
        frontend.deactivate()
        frontend.deactivate()
        expect(fake.addons).toHaveLength(1)
        frontend.reactivate()
        frontend.reactivate()
        expect(fake.addons).toHaveLength(2)
        expect(live()).toBe(true)
    })

    it('attaches one renderer to a tab activated before it was attached', async () => {
        const { frontend, addon, live, attach } = await webglFrontend({ attached: false })
        frontend.reactivate()
        attach()
        const first = addon()
        // What the window focus subscription runs
        frontend['renderer'].recover()
        expect(fake.addons).toHaveLength(1)
        expect(addon()).toBe(first)
        expect(first.disposed).toBe(false)

        frontend.deactivate()
        expect(live()).toBe(false)
        expect(first.gl.lost).toBe(true)
        frontend.reactivate()
        expect(live()).toBe(true)
        expect(fake.addons).toHaveLength(2)
    })
})
