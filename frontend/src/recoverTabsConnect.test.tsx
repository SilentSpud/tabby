/**
 * `recoverTabsConnect`: restored terminal tabs start at boot instead of on their first focus.
 * Boots the real AppShell twice, saving two local tabs in the first and restoring them in the second.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { lastValueFrom } from 'rxjs'
import { AppService, AppShell, ConfigService, Injector, SplitTabComponent, TabRecoveryService, bootstrapPlugins } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { TerminalService } from 'tabby-local'
import { BOOTSTRAP_DATA } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

// The started terminals finish attaching after a test ends (the web platform waits a second for
// fonts), and that last step watches the host's size
;(window as any).ResizeObserver ??= class { observe () { } unobserve () { } disconnect () { } }
// xterm.js asks for the device pixel ratio and measures characters on a 2D canvas jsdom lacks
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener () {}, removeEventListener () {}, addListener () {}, removeListener () {} })) as any
const fakeContext2d = new Proxy({}, {
    get: (_target, prop) => {
        if (prop === 'measureText') {
            return () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
        }
        if (prop === 'getImageData' || prop === 'createImageData') {
            return (_x: number, _y: number, w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h * 4)) })
        }
        if (prop === 'canvas') {
            return document.createElement('canvas')
        }
        return () => undefined
    },
    set: () => true,
})
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
    return kind === '2d' ? fakeContext2d : null
} as any

let dispose: (() => void)|null = null

afterEach(() => {
    dispose?.()
    dispose = null
    document.body.innerHTML = ''
    localStorage.clear()
})

async function settle (ms = 20) {
    flush()
    await new Promise(resolve => setTimeout(resolve, ms))
    flush()
}

async function boot (config: string): Promise<Injector> {
    dispose?.()
    localStorage.setItem(CONFIG_STORAGE_KEY, `enableWelcomeTab: false\nrecoverTabs: true\n${config}`)
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{
            provide: BOOTSTRAP_DATA,
            useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' },
        }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    const host = document.createElement('app-root')
    document.body.append(host)
    const disposeRender = render(() => <AppShell injector={injector} />, host)
    dispose = () => {
        disposeRender()
        injector.destroy()
    }
    await settle()
    return injector
}

/** Saves two local tabs for the next boot to restore */
async function saveTwoTabs (): Promise<void> {
    const injector = await boot('')
    const app = injector.get(AppService)
    // A save the previous test's app had under way can land after localStorage is cleared
    await lastValueFrom(app.tabsRecovered$)
    for (const tab of [...app.tabs]) {
        await app.closeTab(tab, false)
    }
    const terminal = injector.get(TerminalService)
    for (const name of ['one', 'two']) {
        await terminal.openTab({ type: 'local', name, options: { command: '/bin/sh', args: [], env: {} } } as any)
        await settle()
    }
    await injector.get(TabRecoveryService).saveTabs(app.tabs)
}

/** Which restored tabs attached their terminal, the step that starts the session */
async function restoredStarted (config: string): Promise<boolean[]> {
    await saveTwoTabs()
    const app = (await boot(config)).get(AppService)
    await lastValueFrom(app.tabsRecovered$)
    await settle(300)
    // Each restored tab is a split holding the terminal
    const tabs = app.tabs.flatMap(t => t instanceof SplitTabComponent ? t.getAllTabs() : [t]) as BaseTerminalTabComponent<any>[]
    expect(tabs).toHaveLength(2)
    return tabs.map(tab => !!(tab.frontend as any)?.element)
}

// Each test boots the app twice, which takes most of the default 5 s on a busy machine
describe('restored tabs', { timeout: 20000 }, () => {
    it('start only once focused by default', async () => {
        expect((await restoredStarted('')).filter(Boolean)).toHaveLength(1)
    })

    it('all start at boot with recoverTabsConnect', async () => {
        expect(await restoredStarted('recoverTabsConnect: true\n')).toEqual([true, true])
    })
})
