/**
 * ui-core: the Solid AppRoot, TabHeader, split view and friends, rendered on
 * the real core services with the browser platform.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { lastValueFrom } from 'rxjs'
import {
    APP_ROOT_SLOT, AppChromeService, AppService, AppShell, BaseTabComponent, Command, CommandLocation, CommandPaletteService, CommandProvider, CommandService,
    ConfigService, HostAppService, HostWindowService, HotkeysService, Injectable, Injector, ModalService, Platform, PlatformService, SelectorService,
    SplitTabComponent, TabsService, bootstrapPlugins, definePlugin, type PluginDefinition, type TabViewProps,
} from 'tabby-core'
import { BOOTSTRAP_DATA, type BootstrapData } from './boot/boot'
import { builtinPlugins } from './builtins'
import { BrowserHostAppService, CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

function TestTabView (props: TabViewProps<TestTab>) {
    return <div class='test-tab-view'>{props.tab.title}</div>
}

@Injectable()
class TestTab extends BaseTabComponent {
    static view = TestTabView
    static hostTag = 'test-tab'
    constructor (injector: Injector) {
        super(injector)
    }
}

@Injectable()
class LinuxHostApp extends BrowserHostAppService {
    get platform (): Platform { return Platform.Linux }
}

const runToolbarCommand = vi.fn()
const toolbarCommand = Object.assign(new Command(), {
    id: 'test:toolbar',
    label: 'Toolbar test',
    icon: '<svg class="test-icon"></svg>',
    locations: [CommandLocation.LeftToolbar, CommandLocation.StartPage],
    run: async () => runToolbarCommand(),
})

function SidebarSlot () {
    return <div class='test-sidebar'>sidebar</div>
}

const testPlugin = (extra: PluginDefinition['providers'] = []) => definePlugin({
    id: 'ui-core-test',
    providers: [
        { provide: CommandProvider, multi: true, useValue: { provide: async () => [toolbarCommand] } },
        { provide: APP_ROOT_SLOT, multi: true, useValue: { id: 'sidebar', position: 'start', component: SidebarSlot } },
        ...extra ?? [],
    ],
})

function bootstrapData (): BootstrapData {
    return { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' }
}

interface Booted {
    injector: Injector
    root: HTMLElement
    app: AppService
    dispose: () => void
}

let booted: Booted | null = null

async function boot (configYaml = 'enableWelcomeTab: false\n', extra: PluginDefinition['providers'] = []): Promise<Booted> {
    // The built-in sidebar (tabby-sidebar) is off here: these tests
    // check the app root's own chrome and slots
    localStorage.setItem(CONFIG_STORAGE_KEY, configYaml + 'sidebarPlus:\n  enabled: false\n')
    const { injector } = await bootstrapPlugins([...builtinPlugins(browserPlatformPlugin), testPlugin(extra)], {
        providers: [{ provide: BOOTSTRAP_DATA, useValue: bootstrapData() }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    const host = document.createElement('app-root')
    document.body.append(host)
    const disposeRender = render(() => <AppShell injector={injector} />, host)
    await settle()
    booted = {
        injector,
        root: host,
        app: injector.get(AppService),
        dispose: () => {
            disposeRender()
            injector.destroy()
        },
    }
    return booted
}

async function settle (ms = 10) {
    flush()
    await new Promise(resolve => setTimeout(resolve, ms))
    flush()
}

function pointer (type: string, target: EventTarget, x: number, y: number) {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: 'mouse' }))
}

const headers = (root: Element) => [...root.querySelectorAll<HTMLElement>('.tab-bar tab-header')]

beforeEach(() => {
    localStorage.clear()
})

afterEach(() => {
    booted?.dispose()
    booted = null
    delete (globalThis as any).safeModeReason
    document.body.innerHTML = ''
    document.body.className = ''
})

describe('AppRoot', () => {
    it('shows the start page with its commands while no tab is open', async () => {
        const { root } = await boot()
        await settle()
        const start = root.querySelector('start-page')
        expect(start).not.toBeNull()
        expect(start!.classList.contains('content-tab-active')).toBe(true)
        expect(start!.textContent).toContain('Toolbar test')
        expect(root.querySelector('.app-root')!.classList.contains('no-tabs')).toBe(true)
        // Host bindings are mirrored on <app-root> for themes
        expect(root.classList.contains('no-tabs')).toBe(true)
    })

    it('renders tab headers and bodies, and selects tabs on click', async () => {
        const { root, app } = await boot()
        const one = app.openNewTabRaw({ type: TestTab, inputs: { title: 'one' } as any })
        const two = app.openNewTabRaw({ type: TestTab, inputs: { title: 'two' } as any })
        await settle()
        expect(root.querySelector('start-page')).toBeNull()
        expect(headers(root).map(h => h.querySelector('.name')!.textContent)).toEqual(['one', 'two'])
        // Tab numbers are off unless terminal.hideTabIndex is turned off
        expect(headers(root).some(h => h.querySelector('.index'))).toBe(false)
        expect(headers(root)[1].classList.contains('active')).toBe(true)

        const bodies = [...root.querySelectorAll('.content > tab-body')]
        expect(bodies.map(b => b.textContent)).toEqual(['one', 'two'])
        expect(bodies[1].classList.contains('content-tab-active')).toBe(true)

        headers(root)[0].click()
        await settle()
        expect(app.activeTab).toBe(one)
        expect(headers(root)[0].classList.contains('active')).toBe(true)
        expect(bodies[0].classList.contains('content-tab-active')).toBe(true)

        // Reordering the tab bar keeps the bodies where they are
        app.moveTabToIndex(two, 0)
        await settle()
        expect(headers(root).map(h => h.querySelector('.name')!.textContent)).toEqual(['two', 'one'])
        expect([...root.querySelectorAll('.content > tab-body')]).toEqual(bodies)
    })

    it('reorders tabs by dragging their headers', async () => {
        const { root, app } = await boot()
        const one = app.openNewTabRaw({ type: TestTab, inputs: { title: 'one' } as any })
        const two = app.openNewTabRaw({ type: TestTab, inputs: { title: 'two' } as any })
        const three = app.openNewTabRaw({ type: TestTab, inputs: { title: 'three' } as any })
        await settle()
        const list = root.querySelector<HTMLElement>('.tab-bar > .tabs')!
        list.getBoundingClientRect = () => new DOMRect(0, 0, 600, 38)
        headers(root).forEach((el, i) => {
            el.getBoundingClientRect = () => new DOMRect(i * 200, 0, 200, 38)
        })
        const dragged: unknown[] = []
        app.tabDragActive$.subscribe(tab => dragged.push(tab))

        pointer('pointerdown', headers(root)[2], 500, 10)
        pointer('pointermove', window, 450, 10)
        pointer('pointermove', window, 50, 10)
        flush()
        expect(document.body.classList.contains('dnd-dragging')).toBe(true)
        pointer('pointerup', window, 50, 10)
        await settle()
        expect(app.tabs).toEqual([three, one, two])
        expect(dragged).toContain(three)
        expect(dragged.at(-1)).toBeNull()
    })

    it('renames on double click, closes on middle click and opens the context menu', async () => {
        const { root, app, injector } = await boot()
        app.openNewTabRaw({ type: TestTab, inputs: { title: 'one' } as any })
        const two = app.openNewTabRaw({ type: TestTab, inputs: { title: 'two' } as any })
        await settle()
        const rename = vi.spyOn(app, 'renameTab').mockImplementation(() => null)
        const close = vi.spyOn(app, 'closeTab')
        const popup = vi.spyOn(injector.get(PlatformService), 'popupContextMenu').mockImplementation(() => null)

        headers(root)[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        expect(rename).toHaveBeenCalledWith(two)

        headers(root)[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        await settle()
        expect(popup).toHaveBeenCalledTimes(1)
        const menu = popup.mock.calls[0][0]
        expect(menu.length).toBeGreaterThan(0)

        headers(root)[1].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 1 }))
        expect(close).toHaveBeenCalledWith(two, true)
        await settle()
        expect(app.tabs.length).toBe(1)
    })

    it('shows tab progress and activity', async () => {
        const { root, app } = await boot()
        const tab = app.openNewTabRaw({ type: TestTab, inputs: { title: 'one' } as any })
        const other = app.openNewTabRaw({ type: TestTab, inputs: { title: 'two' } as any })
        app.selectTab(other)
        tab.setProgress(40)
        tab.displayActivity()
        await settle(350)
        const header = headers(root)[0]
        expect(header.querySelector<HTMLElement>('.progressbar')!.style.width).toBe('40%')
        expect(header.querySelector('.activity-indicator')).not.toBeNull()
        tab.setProgress('indeterminate')
        await settle(350)
        expect(header.querySelector('.progressbar')!.classList.contains('indeterminate')).toBe(true)
    })

    it('renders toolbar buttons from commands and plugin slots', async () => {
        const { root } = await boot()
        await settle()
        const button = root.querySelector<HTMLElement>('.tab-bar [data-command-id="test:toolbar"]')!
        expect(button.querySelector('svg.test-icon')).not.toBeNull()
        button.click()
        await settle()
        expect(runToolbarCommand).toHaveBeenCalled()

        const window = root.querySelector('.window')!
        expect(window.firstElementChild?.classList.contains('test-sidebar')).toBe(true)
    })

    it('lays out vertical and bottom tab bars', async () => {
        const { root, app, injector } = await boot('enableWelcomeTab: false\nappearance:\n  tabsLocation: left\n')
        app.openNewTabRaw({ type: TestTab, inputs: { title: 'one' } as any })
        await settle()
        const main = root.querySelector('.content.main')!
        expect(main.classList.contains('tabs-on-left')).toBe(true)
        expect(headers(root)[0].classList.contains('vertical')).toBe(true)

        injector.get(ConfigService).store.appearance.tabsLocation = 'bottom'
        await settle()
        expect(main.classList.contains('tabs-on-left')).toBe(false)
        expect(main.classList.contains('tabs-on-top')).toBe(false)
        expect(headers(root)[0].classList.contains('vertical')).toBe(false)
    })

    it('resizes a side tab bar from its inner edge and remembers the width', async () => {
        const { root, injector } = await boot('enableWelcomeTab: false\nappearance:\n  tabsLocation: left\n')
        const config = injector.get(ConfigService)
        const main = root.querySelector<HTMLElement>('.content.main')!
        const handle = () => root.querySelector<HTMLElement>('.tab-bar-resize-handle')!
        // jsdom has no layout: give the shared space and the bar a size
        Object.defineProperty(main, 'clientWidth', { configurable: true, value: 1000 })
        const bar = root.querySelector<HTMLElement>('.tab-bar')!
        bar.getBoundingClientRect = () => ({ width: Number.parseFloat(main.style.getPropertyValue('--side-tab-width')) || 200 }) as DOMRect
        expect(handle().previousElementSibling).toBe(bar)
        expect(handle().getAttribute('role')).toBe('separator')

        const captured = new Set<number>()
        Object.assign(handle(), {
            setPointerCapture: (id: number) => captured.add(id),
            hasPointerCapture: (id: number) => captured.has(id),
            releasePointerCapture: (id: number) => captured.delete(id),
        })
        const drag = (type: string, x: number) => handle().dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, clientX: x, button: 0, isPrimary: true, pointerId: 1,
        }))
        drag('pointerdown', 200)
        drag('pointermove', 2000)
        await settle()
        expect(main.classList.contains('tab-bar-resizing')).toBe(true)
        expect(main.style.getPropertyValue('--side-tab-width')).toBe('600px')
        expect(config.store.appearance.sideTabWidth).toBeNull()
        drag('pointermove', 350)
        drag('pointerup', 350)
        await settle()
        expect(main.classList.contains('tab-bar-resizing')).toBe(false)
        expect(captured.size).toBe(0)
        expect(config.store.appearance.sideTabWidth).toBe(350)
        expect(localStorage.getItem(CONFIG_STORAGE_KEY)).toContain('sideTabWidth: 350')
        expect(main.style.getPropertyValue('--side-tab-width')).toBe('350px')

        handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
        await settle()
        expect(config.store.appearance.sideTabWidth).toBe(340)

        // A right-hand bar grows toward the left
        config.store.appearance.tabsLocation = 'right'
        await settle()
        handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }))
        await settle()
        expect(config.store.appearance.sideTabWidth).toBe(390)

        handle().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await settle()
        expect(config.store.appearance.sideTabWidth).toBeNull()
        expect(main.style.getPropertyValue('--side-tab-width')).toBe('')

        config.store.appearance.tabsLocation = 'top'
        await settle()
        expect(root.querySelector('.tab-bar-resize-handle')).toBeNull()
    })

    it('ignores an out-of-range stored side tab width', async () => {
        const { root } = await boot('enableWelcomeTab: false\nappearance:\n  tabsLocation: left\n  sideTabWidth: 5000\n')
        expect(root.querySelector<HTMLElement>('.content.main')!.style.getPropertyValue('--side-tab-width')).toBe('')
    })

    it('draws window buttons in a frameless Linux window, unless a slot claims the corner', async () => {
        const { root, injector } = await boot('enableWelcomeTab: false\n', [
            { provide: HostAppService, useClass: LinuxHostApp },
        ])
        expect(root.querySelector('.tab-bar window-controls')).not.toBeNull()
        expect(root.querySelector('title-bar')).toBeNull()
        expect(root.querySelector('.tab-bar .btn-space')!.hasAttribute('data-tauri-drag-region')).toBe(true)

        injector.get(AppChromeService).claimCorner('top-right', 'test')
        await settle()
        expect(root.querySelector('.tab-bar window-controls')).toBeNull()

        // Vertical tabs need a title bar, which carries the buttons
        injector.get(AppChromeService).claimCorner('top-right', 'test', false)
        injector.get(ConfigService).store.appearance.tabsLocation = 'right'
        await settle()
        expect(root.querySelector('title-bar window-controls')).not.toBeNull()
        expect(root.querySelector('title-bar .title')!.hasAttribute('data-tauri-drag-region')).toBe(true)
    })

    it('reports the window buttons to the host and shows the state it reports', async () => {
        const { root, injector } = await boot('enableWelcomeTab: false\n', [
            { provide: HostAppService, useClass: LinuxHostApp },
        ])
        const hostWindow = injector.get(HostWindowService) as any
        const reported = vi.spyOn(hostWindow, 'setWindowButtons')
        window.dispatchEvent(new Event('resize'))
        await settle()
        const last = reported.mock.calls.at(-1)!
        expect((last[1] as any[]).map(b => b.button)).toEqual(['minimize', 'maximize', 'close'])

        hostWindow.windowButtonState.next({ hovered: 'close', pressed: 'minimize' })
        await settle()
        expect(root.querySelector('.tab-bar .btn-close-window')!.classList.contains('hover')).toBe(true)
        expect(root.querySelector('.tab-bar .btn-minimize')!.classList.contains('pressed')).toBe(true)
        expect(root.querySelector('.tab-bar .btn-maximize')!.classList.contains('hover')).toBe(false)
    })

    it('opens the safe mode modal when plugins were disabled', async () => {
        (globalThis as any).safeModeReason = new Error('plugin exploded')
        await boot()
        await settle(20)
        const modal = document.querySelector('.tabby-modal-content')
        expect(modal?.textContent).toContain('plugin exploded')
        expect(booted!.injector.get(ModalService).hasOpenModals()).toBe(true)
    })

    it('opens the transfers menu when a transfer starts and hides it when emptied', async () => {
        const { root, injector } = await boot()
        await settle()
        const toggle = root.querySelector<HTMLElement>('.btn-transfers')!
        expect(toggle.hidden).toBe(true)
        const transfer = {
            getName: () => 'file.txt',
            getSize: () => 100,
            getCompletedBytes: () => 50,
            getSpeed: () => 0,
            getStatus: () => null,
            isComplete: () => false,
            isCancelled: () => false,
            cancel: vi.fn(),
        }
        ;(injector.get(PlatformService) as any).fileTransferStarted.next(transfer)
        await settle(20)
        expect(toggle.hidden).toBe(false)
        expect(document.querySelector('.transfers-menu')?.textContent).toContain('file.txt')

        injector.get(AppChromeService).hideNativeTransfers = true
        await settle(20)
        expect(root.querySelector('.btn-transfers')).toBeNull()
    })
})

describe('SplitTabView', () => {
    async function splitOfTwo () {
        const b = await boot()
        const left = b.app.openNewTab({ type: TestTab, inputs: { title: 'left' } as any })
        const split = b.app.tabs[0] as SplitTabComponent
        await settle()
        await lastValueFrom(split.initialized$, { defaultValue: undefined })
        const right = b.injector.get(TabsService).create({ type: TestTab, inputs: { title: 'right' } as any })
        await split.addTab(right, left, 'r')
        await settle()
        const host = split.hostElement!
        return { ...b, split, left, right, host }
    }

    it('renders spanners, drop zones and pane labels', async () => {
        const { split, host } = await splitOfTwo()
        expect(host.querySelectorAll('split-tab-spanner').length).toBe(1)
        expect(host.querySelectorAll('split-tab-drop-zone').length).toBe(split._dropZones.length)
        expect(host.querySelectorAll('split-tab-pane-label').length).toBe(2)
        const spanner = host.querySelector<HTMLElement>('split-tab-spanner')!
        expect(spanner.classList.contains('h')).toBe(true)
        expect(spanner.style.left).toBe('50%')
        // Drop zones only accept drags while a tab is dragged
        expect(host.querySelector('split-tab-drop-zone.active')).toBeNull()
    })

    it('resizes panes with the spanner and equalizes on double click', async () => {
        const { split, host } = await splitOfTwo()
        const overlay = host.querySelector<HTMLElement>('.split-tab-overlay')!
        Object.defineProperty(overlay, 'clientWidth', { value: 1000 })
        const spanner = host.querySelector<HTMLElement>('split-tab-spanner')!
        Object.defineProperty(spanner, 'offsetLeft', { value: 495 })

        spanner.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 500 }))
        flush()
        expect(spanner.classList.contains('active')).toBe(true)
        expect(split._spannerResizing).toBe(true)
        overlay.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 700 }))
        expect(spanner.style.left).toBe('700px')
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 700 }))
        await settle()
        expect(split._spannerResizing).toBe(false)
        expect(split.root.ratios[0]).toBeCloseTo(0.7)
        expect(split.root.ratios[1]).toBeCloseTo(0.3)
        const after = host.querySelector<HTMLElement>('split-tab-spanner')!
        expect(after.style.left).toBe('70%')

        after.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await settle()
        expect(split.root.ratios).toEqual([0.5, 0.5])
    })

    it('splits a tab dragged from the tab bar onto a drop zone', async () => {
        const { root, app, split, host } = await splitOfTwo()
        const extra = app.openNewTabRaw({ type: TestTab, inputs: { title: 'extra' } as any })
        app.selectTab(split)
        await settle()
        const header = headers(root).find(h => h.textContent?.includes('extra'))!
        header.getBoundingClientRect = () => new DOMRect(200, 0, 200, 38)
        root.querySelector<HTMLElement>('.tab-bar > .tabs')!.getBoundingClientRect = () => new DOMRect(0, 0, 400, 38)

        // The right-edge zone of the whole split
        const index = split._dropZones.findIndex(z => z.type === 'relative' && !z.relativeTo && z.side === 'r')
        const zone = host.querySelectorAll<HTMLElement>('split-tab-drop-zone')[index]
        const target = zone.querySelector<HTMLElement>('div')!
        target.getBoundingClientRect = () => new DOMRect(900, 100, 20, 400)

        pointer('pointerdown', header, 300, 10)
        pointer('pointermove', window, 350, 60)
        flush()
        expect(zone.classList.contains('active')).toBe(true)
        pointer('pointermove', window, 910, 300)
        flush()
        expect(zone.classList.contains('highlighted')).toBe(true)
        pointer('pointerup', window, 910, 300)
        await settle(20)

        expect(split.getAllTabs()).toContain(extra)
        expect(app.tabs).not.toContain(extra)
        expect(host.querySelectorAll(':scope > test-tab').length).toBe(3)
    })

    it('drags a pane out of the split into the tab bar', async () => {
        const { root, app, split, right, host } = await splitOfTwo()
        root.querySelector<HTMLElement>('.tab-bar > .tabs')!.getBoundingClientRect = () => new DOMRect(0, 0, 400, 38)
        headers(root)[0].getBoundingClientRect = () => new DOMRect(0, 0, 200, 38)
        const label = [...host.querySelectorAll('split-tab-pane-label')].find(l => l.textContent?.includes('right'))!
        const handle = label.querySelector<HTMLElement>('.rearrange-label')!
        handle.getBoundingClientRect = () => new DOMRect(600, 200, 100, 40)

        pointer('pointerdown', handle, 650, 220)
        pointer('pointermove', window, 600, 150)
        pointer('pointermove', window, 300, 10)
        pointer('pointerup', window, 300, 10)
        await settle(20)

        expect(split.getAllTabs()).not.toContain(right)
        expect(app.tabs.length).toBe(2)
        expect((app.tabs[1] as SplitTabComponent).getAllTabs()).toEqual([right])
    })
})

describe('SelectorModal', () => {
    it('renders option icons with ProfileIcon and runs the chosen callback', async () => {
        const { injector } = await boot()
        const callback = vi.fn()
        const result = injector.get(SelectorService).show('Pick', [
            { name: 'Alpha', icon: 'nf nf-fa-terminal', color: 'red', result: 1, callback },
            { name: 'Beta', icon: '<svg class="custom"></svg>', result: 2 },
        ])
        await settle(20)
        const items = [...document.querySelectorAll<HTMLElement>('.selector-modal .selector-option')]
        expect(items.length).toBe(2)
        expect(items[0].querySelector('profile-icon i.nf.nf-fa-terminal')).not.toBeNull()
        expect(items[0].querySelector<HTMLElement>('profile-icon i')!.style.color).toBe('red')
        expect(items[1].querySelector('profile-icon svg.custom')).not.toBeNull()
        items[0].click()
        await expect(result).resolves.toBe(1)
        await settle(10)
        expect(callback).toHaveBeenCalled()
    })

    it('filters, heads each group, moves with the arrows and picks with Enter', async () => {
        const { injector } = await boot()
        const result = injector.get(SelectorService).show('Pick', [
            { name: 'Alpha', group: 'One', result: 1 },
            { name: 'Beta', group: 'One', result: 2 },
            { name: 'Gamma', group: 'Two', description: 'third', result: 3 },
        ])
        await settle(20)
        const input = document.querySelector<HTMLInputElement>('.selector-modal [data-slot=command-input]')!
        const key = (k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
        expect([...document.querySelectorAll('.selector-modal .group-header')].map(x => x.textContent)).toEqual(['One', 'Two'])
        expect(document.querySelector('.selector-option kbd')!.textContent).toBe('ENTER')

        key('ArrowDown')
        await settle()
        key('ArrowDown')
        await settle()
        const options = [...document.querySelectorAll<HTMLElement>('.selector-option')]
        expect(options[2].querySelector('kbd')).not.toBeNull()
        expect(options[2].textContent).toContain('third')

        input.value = 'bet'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await settle()
        expect([...document.querySelectorAll('.selector-option .title')].map(x => x.textContent)).toEqual(['Beta'])
        key('Enter')
        await expect(result).resolves.toBe(2)
    })

    it('edits the selected option with Backspace and offers free input', async () => {
        const { injector } = await boot()
        const result = injector.get(SelectorService).show('Pick', [
            { name: 'saved', freeInputEquivalent: 'user@saved', result: 'saved' },
            { name: 'Connect', freeInputPattern: 'Connect to %s', result: 'free' },
        ])
        await settle(20)
        const input = document.querySelector<HTMLInputElement>('.selector-modal [data-slot=command-input]')!
        expect(document.querySelector('.selector-option')!.textContent).toContain('BACKSPACE')
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
        await settle()
        expect(input.value).toBe('user@saved')
        expect([...document.querySelectorAll('.selector-option .title')].map(x => x.textContent)).toContain('Connect to user@saved')
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace', bubbles: true }))
        ;[...document.querySelectorAll<HTMLElement>('.selector-option')].find(x => x.textContent!.includes('Connect to'))!.click()
        await expect(result).resolves.toBe('free')
    })

    it('dismisses on Escape', async () => {
        const { injector } = await boot()
        const result = injector.get(SelectorService).show('Pick', [{ name: 'Alpha', result: 1 }])
        await settle(20)
        const input = document.querySelector<HTMLInputElement>('.selector-modal [data-slot=command-input]')!
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await expect(result.catch(() => 'dismissed')).resolves.toBe('dismissed')
        expect(document.querySelector('.selector-modal')).toBeNull()
    })
})

describe('Command palette', () => {
    const runPane = vi.fn()
    // Only answers for the focused pane, which the palette asks about too
    const paneProvider = {
        provide: CommandProvider, multi: true, useValue: {
            provide: async ({ tab }: { tab?: BaseTabComponent }) => tab instanceof TestTab
                ? [{ id: 'test:pane', label: 'Pane command', category: 'Test', locations: [], run: async () => runPane(tab.title) }]
                : [],
        },
    }
    const labels = () => [...document.querySelectorAll('.command-palette .command-palette-label')].map(x => x.textContent)
    const input = () => document.querySelector<HTMLInputElement>('.command-palette [data-slot=command-input]')!

    it('lists every provider\'s commands for the tab and its focused pane, the tabs and the settings pages', async () => {
        const { injector, app } = await boot(undefined, [paneProvider])
        app.openNewTab({ type: TestTab, inputs: { title: 'left' } as any })
        await settle()
        const shown = injector.get(CommandPaletteService).show()
        await settle(20)
        expect(labels()).toEqual(expect.arrayContaining(['Toolbar test', 'Pane command', 'Close tab', 'Hotkeys', 'Config file', 'left']))
        // Not itself
        expect(labels()).not.toContain('Command palette')
        expect([...document.querySelectorAll('.command-palette-group')].map(x => x.textContent)).toEqual(['Commands', 'Profiles', 'Open tabs'])
        const hotkeys = [...document.querySelectorAll('.command-palette-item')].find(x => x.querySelector('.command-palette-label')!.textContent === 'Hotkeys')!
        expect(hotkeys.querySelector('.command-palette-category')!.textContent).toBe('Settings')

        input().value = '>pane'
        input().dispatchEvent(new Event('input', { bubbles: true }))
        await settle()
        expect(labels()[0]).toBe('Pane command')
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        await shown
        expect(runPane).toHaveBeenCalledWith('left')
        expect(injector.get(CommandPaletteService).getRecentIds()).toEqual(['command:test:pane'])
    })

    it('puts recently used items on top, and opens once', async () => {
        localStorage.setItem('commandPaletteRecent', JSON.stringify(['command:test:toolbar']))
        const { injector } = await boot()
        const palette = injector.get(CommandPaletteService)
        // A second request while the first is collecting commands opens nothing more
        void palette.show()
        await palette.show()
        await settle(20)
        expect(document.querySelectorAll('.command-palette')).toHaveLength(1)
        expect(document.querySelector('.command-palette-group')!.textContent).toBe('Recently used')
        expect(labels()[0]).toBe('Toolbar test')
        await palette.toggle()
        await settle(10)
        expect(document.querySelector('.command-palette')).toBeNull()
    })

    it('opens from its tab bar button and from the hotkey, also while a terminal has focus, and toggles', async () => {
        const { injector, root } = await boot(undefined, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const button = root.querySelector<HTMLElement>('[data-command-id="core:command-palette"]')!
        expect(button).not.toBeNull()
        button.click()
        await settle(20)
        expect(document.querySelector('.command-palette')).not.toBeNull()
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await settle(10)
        expect(document.querySelector('.command-palette')).toBeNull()

        // As xterm.js would: its textarea has focus and the hotkey reaches HotkeysService
        const textarea = document.createElement('textarea')
        textarea.className = 'xterm-helper-textarea'
        root.append(textarea)
        textarea.focus()
        await injector.get(CommandService).runHotkey('command-selector')
        await settle(20)
        expect(document.querySelector('.command-palette')).not.toBeNull()
        await injector.get(CommandService).runHotkey('command-selector')
        await settle(10)
        expect(document.querySelector('.command-palette')).toBeNull()
        expect(document.activeElement).toBe(textarea)
    })
})

describe('Hotkeys', () => {
    it('fire once while held, unless they repeat', async () => {
        const { injector } = await boot('enableWelcomeTab: false\nhotkeys:\n  next-tab: [F8]\n', [{ provide: HostAppService, useClass: LinuxHostApp }])
        const hotkeys = injector.get(HotkeysService)
        const fired: string[] = []
        hotkeys.unfilteredHotkey$.subscribe(id => fired.push(id))
        let time = 1000
        // The service skips an event with the same timestamp as the last one
        const push = (type: 'keydown'|'keyup', init: KeyboardEventInit) => {
            const event = new KeyboardEvent(type, init)
            Object.defineProperty(event, 'timeStamp', { value: time++ })
            hotkeys.pushKeyEvent(type, event)
        }
        const hold = (key: string, mods: KeyboardEventInit, repeats: number) => {
            for (let i = 0; i <= repeats; i++) {
                push('keydown', { key, code: key, ...mods, repeat: i > 0 })
            }
            push('keyup', { key, code: key, ...mods })
        }

        hold('F11', {}, 3)
        expect(fired).toEqual(['toggle-fullscreen'])

        fired.length = 0
        hold('F8', {}, 2)
        expect(fired).toEqual(['next-tab', 'next-tab', 'next-tab'])
    })
})
