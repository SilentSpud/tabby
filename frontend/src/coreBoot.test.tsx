import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render } from '@solidjs/web'
import { createMemo, createRoot, flush } from 'solid-js'
import { lastValueFrom } from 'rxjs'
import {
    AppService, AppShell, BaseTabComponent, ConfigProxy, ConfigService, Injectable, Injector, ProfilesService,
    SplitTabComponent, TabsService, bootstrapPlugins, type TabViewProps,
} from 'tabby-core'
import * as yaml from 'js-yaml'
import { BOOTSTRAP_DATA, type BootstrapData } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

function bootstrapData (config: Record<string, any> = {}): BootstrapData {
    return { config, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' }
}

async function bootCore (configYaml = 'enableWelcomeTab: false\n'): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, configYaml)
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{ provide: BOOTSTRAP_DATA, useValue: bootstrapData() }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    return injector
}

/** Reads `fn` in a computation and records each value it settles on */
function track<T> (fn: () => T): { values: T[], dispose: () => void } {
    const values: T[] = []
    let dispose!: () => void
    createRoot(d => {
        dispose = d
        const memo = createMemo(fn)
        createMemo(() => {
            values.push(memo())
        })
    })
    flush()
    return { values, dispose }
}

function TestTabView (props: TabViewProps<TestTab>) {
    return <div class='test-tab-view'>{props.tab.title}</div>
}

@Injectable()
class TestTab extends BaseTabComponent {
    static view = TestTabView
    static hostTag = 'test-tab'
    initCalls = 0
    afterViewInitCalls = 0
    hostAttachedAtAfterViewInit = false

    constructor (injector: Injector) {
        super(injector)
    }

    ngOnInit () {
        this.initCalls++
    }

    ngAfterViewInit () {
        this.afterViewInitCalls++
        this.hostAttachedAtAfterViewInit = !!this.hostElement?.parentElement
    }
}

beforeEach(() => {
    localStorage.clear()
})

afterEach(() => {
    document.body.innerHTML = ''
})

describe('ConfigProxy', () => {
    it('reads defaults, writes through to the real object and is reactive per key', () => {
        const real: Record<string, any> = { appearance: {} }
        const proxy = new ConfigProxy(real, { appearance: { dock: 'off', tabsLocation: 'top' }, language: null }) as any
        const dock = track(() => proxy.appearance.dock)
        const tabs = track(() => proxy.appearance.tabsLocation)
        expect(dock.values).toEqual(['off'])

        proxy.appearance.dock = 'top'
        flush()
        expect(real.appearance.dock).toBe('top')
        expect(dock.values).toEqual(['off', 'top'])
        expect(tabs.values).toEqual(['top'])

        // Mutation compatibility: nested objects keep their identity
        expect(proxy.appearance).toBe(proxy.appearance)
        dock.dispose()
        tabs.dispose()
    })
})

describe('core plugin boot with the browser platform', () => {
    it('loads config from the platform and keeps changed$/save() semantics', async () => {
        const injector = await bootCore('enableWelcomeTab: false\nappearance:\n  tabsLocation: bottom\n')
        const config = injector.get(ConfigService)
        expect(config.store.appearance.tabsLocation).toBe('bottom')
        // defaults still apply to keys the file does not set
        expect(config.store.appearance.dock).toBe('off')

        const seen = track(() => config.store.appearance.tabsLocation)
        const changes: unknown[] = []
        config.changed$.subscribe(() => changes.push(config.store.appearance.tabsLocation))

        config.store.appearance.tabsLocation = 'left'
        flush()
        expect(seen.values).toEqual(['bottom', 'left'])

        await config.save()
        flush()
        expect(changes).toEqual(['left'])
        expect(localStorage.getItem(CONFIG_STORAGE_KEY)).toContain('tabsLocation: left')
        seen.dispose()
        injector.destroy()
    })

    it('saves only what was set: defaults read through a profile stay out of the file', async () => {
        const injector = await bootCore(
            'enableWelcomeTab: false\nprofiles:\n  - id: ssh:custom:a\n    type: ssh\n    name: A\n    options:\n      host: example.com\n',
        )
        const config = injector.get(ConfigService)
        const saved = () => yaml.load(localStorage.getItem(CONFIG_STORAGE_KEY)!) as any
        await config.save()
        const before = saved()
        expect(before.profiles[0].options).toEqual({ host: 'example.com' })

        // What connecting reads (Eugeny/tabby#12009)
        const profile: any = injector.get(ProfilesService).getConfigProxyForProfile(config.store.profiles[0])
        expect(profile.options.privateKeys).toEqual([])
        expect(profile.options.algorithms.kex.length).toBeGreaterThan(0)
        void [profile.options.forwardedPorts, profile.options.scripts, config.store.pluginBlacklist]
        await config.save()
        expect(saved()).toEqual(before)

        profile.options.privateKeys.push('~/.ssh/id_ed25519')
        await config.save()
        expect(saved().profiles[0].options).toEqual({ host: 'example.com', privateKeys: ['~/.ssh/id_ed25519'] })
    })

    it('opens the welcome tab when enabled and renders it in the app root', async () => {
        const injector = await bootCore('enableWelcomeTab: true\n')
        const app = injector.get(AppService)
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <AppShell injector={injector} />, root)
        for (let i = 0; i < 20 && !root.querySelector('welcome-page'); i++) {
            await new Promise(resolve => setTimeout(resolve, 10))
            flush()
        }
        expect(app.tabs.length).toBe(1)
        expect(root.querySelector('[data-testid="tab-bar"]')?.textContent).toContain(app.tabs[0].title)
        expect(root.querySelector('welcome-page.tab-view')).not.toBeNull()
        dispose()
        injector.destroy()
    })
})

describe('tabs', () => {
    it('creates tabs through the injector and renders their view into a movable host', async () => {
        const injector = await bootCore()
        const tabs = injector.get(TabsService)
        const tab = tabs.create({ type: TestTab, inputs: { title: 'hello' } as any }) as TestTab
        expect(tab).toBeInstanceOf(TestTab)
        expect(tab.title).toBe('hello')

        const a = document.createElement('div')
        const b = document.createElement('div')
        document.body.append(a, b)
        const host = tab.insertIntoContainer(a)
        flush()
        expect(host.tagName).toBe('TEST-TAB')
        expect(host.classList.contains('tab-view')).toBe(true)
        expect(a.querySelector('.test-tab-view')?.textContent).toBe('hello')
        expect(tab.initCalls).toBe(1)
        expect(tab.afterViewInitCalls).toBe(1)
        expect(tab.hostAttachedAtAfterViewInit).toBe(true)

        // Moving keeps the same rendered element and does not re-run hooks
        expect(tab.insertIntoContainer(b)).toBe(host)
        expect(b.contains(host)).toBe(true)
        expect(a.childElementCount).toBe(0)
        expect(tab.initCalls).toBe(1)

        // Title changes reach the view reactively
        tab.setTitle('renamed')
        flush()
        expect(b.querySelector('.test-tab-view')?.textContent).toBe('renamed')

        tab.destroy()
        flush()
        expect(host.isConnected).toBe(false)
        injector.destroy()
    })

    it('keeps AppService.tabs reactive and replaces the array on changes', async () => {
        const injector = await bootCore()
        const app = injector.get(AppService)
        const counts = track(() => app.tabs.length)
        const active = track(() => app.activeTab?.title ?? null)
        const before = app.tabs

        const first = app.openNewTabRaw({ type: TestTab, inputs: { title: 'one' } as any })
        flush()
        expect(app.tabs).not.toBe(before)
        app.openNewTabRaw({ type: TestTab, inputs: { title: 'two' } as any })
        flush()
        expect(counts.values.at(-1)).toBe(2)
        expect(active.values.at(-1)).toBe('two')

        app.selectTab(first)
        flush()
        expect(active.values.at(-1)).toBe('one')

        await app.closeTab(first)
        flush()
        expect(counts.values.at(-1)).toBe(1)
        counts.dispose()
        active.dispose()
        injector.destroy()
    })

    it('lays out split tabs with child panes inside the split host', async () => {
        const injector = await bootCore()
        const app = injector.get(AppService)
        const left = app.openNewTab({ type: TestTab, inputs: { title: 'left' } as any })
        const split = app.tabs[0] as SplitTabComponent
        expect(split).toBeInstanceOf(SplitTabComponent)
        const container = document.createElement('div')
        document.body.append(container)
        const host = split.insertIntoContainer(container)
        flush()
        await lastValueFrom(split.initialized$, { defaultValue: undefined })
        expect(split.getAllTabs()).toEqual([left])
        const right = injector.get(TabsService).create({ type: TestTab, inputs: { title: 'right' } as any })
        await split.addTab(right, left, 'r')
        flush()

        expect(host.tagName).toBe('SPLIT-TAB')
        const panes = [...host.querySelectorAll(':scope > test-tab')]
        expect(panes.map(p => p.textContent)).toEqual(['left', 'right'])
        expect(split.getAllTabs()).toEqual([left, right])
        split.destroy()
        flush()
        injector.destroy()
    })
})
