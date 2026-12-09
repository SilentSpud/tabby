/**
 * Closed tabs must be garbage collectable (docs/migration/sweeps/perf.md): opens and closes tabs
 * in the real AppShell and checks WeakRefs to them after a forced GC.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { lastValueFrom } from 'rxjs'
import { AppService, AppShell, BaseTabComponent, ConfigService, Injectable, Injector, bootstrapPlugins } from 'tabby-core'
import { TerminalService } from 'tabby-local'
import { BOOTSTRAP_DATA } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

// node:v8 / node:vm have no type declarations in the frontend project
const v8: { setFlagsFromString: (flags: string) => void } = await import('node:v8' as string)
v8.setFlagsFromString('--expose-gc')
// xterm.js asks for the device pixel ratio media query
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener () {}, removeEventListener () {}, addListener () {}, removeListener () {} })) as any
const vm: { runInNewContext: (code: string) => unknown } = await import('node:vm' as string)
const gc = vm.runInNewContext('gc') as () => void

function TestTabView () {
    return <div class='test-tab-body'>body</div>
}

@Injectable()
class TestTab extends BaseTabComponent {
    static view = TestTabView
    static hostTag = 'test-tab'
    constructor (injector: Injector) {
        super(injector)
    }
}

let dispose: (() => void)|null = null
let rootInjector: Injector|null = null

afterEach(() => {
    dispose?.()
    dispose = null
    document.body.innerHTML = ''
})

async function settle (ms = 20) {
    flush()
    await new Promise(resolve => setTimeout(resolve, ms))
    flush()
}

async function boot (sidebar: boolean): Promise<AppService> {
    localStorage.clear()
    localStorage.setItem(CONFIG_STORAGE_KEY, `enableWelcomeTab: false\nsidebarPlus:\n  enabled: ${sidebar}\n`)
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{
            provide: BOOTSTRAP_DATA,
            useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' },
        }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    rootInjector = injector
    const host = document.createElement('app-root')
    document.body.append(host)
    const disposeRender = render(() => <AppShell injector={injector} />, host)
    dispose = () => {
        disposeRender()
        injector.destroy()
    }
    await settle()
    return injector.get(AppService)
}

async function openAndClose (app: AppService, count: number, open?: (i: number) => Promise<BaseTabComponent>): Promise<WeakRef<object>[]> {
    const refs: WeakRef<object>[] = []
    for (let i = 0; i < count; i++) {
        const tab = open ? await open(i) : app.openNewTabRaw({ type: TestTab, inputs: { title: `t${i}` } as any })
        await settle()
        refs.push(new WeakRef(tab))
    }
    for (const ref of refs) {
        const tab = ref.deref() as BaseTabComponent
        await app.closeTab(app.getParentTab(tab) ?? tab, false)
        await settle()
    }
    // Let timers that still mention the tabs run out (the terminal tab has 1 s and 2 s ones)
    await settle(2500)
    return refs
}

async function alive (refs: WeakRef<object>[]): Promise<number> {
    for (let i = 0; i < 3; i++) {
        gc()
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    return refs.filter(r => r.deref()).length
}

describe('closed tabs', () => {
    for (const sidebar of [false, true]) {
        it(`are garbage collected (sidebar ${sidebar ? 'on' : 'off'})`, async () => {
            const app = await boot(sidebar)
            const refs = await openAndClose(app, 10)
            expect(app.tabs.length).toBe(0)
            expect(await alive(refs)).toBe(0)
        })
    }

    it('are garbage collected (local terminal tabs)', async () => {
        const app = await boot(true)
        const terminal = rootInjector!.get(TerminalService)
        const refs = await openAndClose(app, 5, async i => (await terminal.openTab({
            type: 'local', name: `sh${i}`, options: { command: '/bin/sh', args: [], env: {} },
        } as any))!)
        expect(app.tabs.length).toBe(0)
        expect(await alive(refs)).toBe(0)
    })
})
