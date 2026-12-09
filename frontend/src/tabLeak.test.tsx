/**
 * Closed tabs must be garbage collectable (docs/migration/sweeps/perf.md): opens and closes tabs
 * in the real AppShell and checks WeakRefs to them after a forced GC.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as v8 from 'node:v8'
import * as vm from 'node:vm'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { lastValueFrom } from 'rxjs'
import { AppService, AppShell, BaseTabComponent, ConfigService, Injectable, Injector, bootstrapPlugins } from 'tabby-core'
import { BOOTSTRAP_DATA } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

v8.setFlagsFromString('--expose-gc')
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

async function openAndClose (app: AppService, count: number): Promise<WeakRef<object>[]> {
    const refs: WeakRef<object>[] = []
    for (let i = 0; i < count; i++) {
        const tab = app.openNewTabRaw({ type: TestTab, inputs: { title: `t${i}` } as any })
        await settle()
        refs.push(new WeakRef(tab))
    }
    for (const ref of refs) {
        const tab = ref.deref() as BaseTabComponent
        await app.closeTab(app.getParentTab(tab) ?? tab, false)
        await settle()
    }
    // Let pending timers and microtasks that still mention the tabs run out
    await settle(200)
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
})
