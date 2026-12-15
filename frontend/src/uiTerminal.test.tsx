/**
 * ui-terminal: tabby-terminal / tabby-local Solid components and plugin wiring
 * on the real core services with the browser platform.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@solidjs/web'
import { createStore, flush } from 'solid-js'
import { Subject, lastValueFrom } from 'rxjs'
import { ConfigService, HostAppService, HotkeysService, InjectorProvider, NotificationsService, Platform, PlatformService, ProfileProvider, bootstrapPlugins, type Injector } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { ColorSchemePreview, LoginScriptsSettings, SearchPanel, TerminalColorSchemeProvider, TerminalDecorator, type LoginScriptsOptions } from 'tabby-terminal'
import { HighlightSettingsTab } from '../../plugins/tabby-terminal/src/components/highlightSettingsTab.component'
import { EnvironmentEditor, LocalProfilesService, TerminalService } from 'tabby-local'
import { parseCommandLine, quoteCommandLine } from '../../plugins/tabby-local/src/components/commandLineEditor.component'
import { BOOTSTRAP_DATA } from './boot/boot'
import { builtinPlugins } from './builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from './platform/browser'

let cleanup: (() => void)[] = []

afterEach(() => {
    for (const fn of cleanup.reverse()) {
        fn()
    }
    cleanup = []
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

function mount (injector: Injector, view: () => any): HTMLElement {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <InjectorProvider value={injector}>{view()}</InjectorProvider>, root)
    cleanup.push(dispose)
    flush()
    return root
}

function input (el: HTMLInputElement, value: string) {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('command line helpers', () => {
    it('round-trips quoting and parsing', () => {
        const line = quoteCommandLine({ command: '/bin/bash', args: ['-c', 'echo "a b"'] })
        expect(parseCommandLine(line)).toEqual({ command: '/bin/bash', args: ['-c', 'echo "a b"'] })
        expect(parseCommandLine('')).toEqual({ command: '', args: [] })
    })
})

describe('tabby-terminal / tabby-local plugins', () => {
    it('register their services and providers', async () => {
        const injector = await boot()
        expect(injector.get(TerminalService)).toBeTruthy()
        expect(injector.getAll(ProfileProvider).some(p => p instanceof LocalProfilesService)).toBe(true)
        expect(injector.getAll(TerminalDecorator).length).toBeGreaterThan(0)
        expect(injector.getAll(TerminalColorSchemeProvider).length).toBeGreaterThan(0)
        const settingsIds = injector.getAll(SettingsTabProvider).map(p => p.id)
        expect(settingsIds).toEqual(expect.arrayContaining(['terminal', 'terminal-appearance', 'terminal-color-scheme', 'terminal-highlight']))
        expect(injector.get(ConfigService).store.terminal.frontend).toBe('xterm-webgl')
    })
})

describe('settings components', () => {
    it('HighlightSettingsTab adds rules and flags unsafe regexes', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        const root = mount(injector, () => <HighlightSettingsTab />)
        const buttons = () => [...root.querySelectorAll('button')]
        // config.save() bumps the store's epoch asynchronously
        const settle = async () => {
            await new Promise(resolve => setTimeout(resolve, 10))
            flush()
        }
        buttons().find(b => b.textContent?.includes('Add log level examples'))!.click()
        await settle()
        expect(config.store.terminal.highlight.rules).toHaveLength(4)
        expect(root.querySelectorAll('.highlight-rule')).toHaveLength(4)

        const pattern = root.querySelector<HTMLInputElement>('.highlight-rule input[type=text]')!
        input(pattern, '(a+)+')
        await settle()
        expect(config.store.terminal.highlight.rules[0].pattern).toBe('(a+)+')
        expect(pattern.classList.contains('tw:border-destructive')).toBe(true)
        expect(root.querySelector('.highlight-rule .tw\\:text-destructive')?.textContent).toContain('Nested repetition')
    })

    it('HighlightSettingsTab edits table rules and their conditions', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        const root = mount(injector, () => <HighlightSettingsTab />)
        const settle = async () => {
            await new Promise(resolve => setTimeout(resolve, 10))
            flush()
        }
        const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent?.includes(text))!
        button('New table rule').click()
        await settle()
        const rule = () => config.store.terminal.highlight.rules[0]
        expect(rule()).toMatchObject({ type: 'table', column: '', conditions: [{ op: '>', value: 80 }] })

        input(root.querySelector<HTMLInputElement>('.highlight-table-rule input[aria-label="Column header"]')!, '^Temp')
        await settle()
        expect(rule().column).toBe('^Temp')

        button('Add condition').click()
        await settle()
        expect(rule().conditions).toHaveLength(2)
        const op = root.querySelectorAll<HTMLSelectElement>('.highlight-condition select')[1]
        op.selectedIndex = 5
        op.dispatchEvent(new Event('change', { bubbles: true }))
        await settle()
        expect(rule().conditions[1]).toMatchObject({ op: 'between', value: 0, max: 10 })
        const to = root.querySelectorAll<HTMLInputElement>('.highlight-condition')[1].querySelector<HTMLInputElement>('input[aria-label="To"]')!
        input(to, '95')
        await settle()
        expect(rule().conditions[1].max).toBe(95)

        op.selectedIndex = 0
        op.dispatchEvent(new Event('change', { bubbles: true }))
        await settle()
        const pattern = root.querySelectorAll('.highlight-condition')[1].querySelector<HTMLInputElement>('input[aria-label="Pattern"]')!
        input(pattern, '(a+)+')
        await settle()
        expect(root.querySelectorAll('.highlight-condition')[1].textContent).toContain('Nested repetition')

        root.querySelectorAll<HTMLButtonElement>('button[aria-label="Delete condition"]')[0].click()
        await settle()
        expect(rule().conditions.map((c: any) => c.op)).toEqual(['regex'])
    })

    it('HighlightSettingsTab imports and exports rules', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        const platform = injector.get(PlatformService)
        const notifications = injector.get(NotificationsService)
        config.store.terminal.highlight.rules = [{ pattern: 'ERROR', background: '#ff0000' }, { pattern: 'WARN', background: '#ffff00' }]
        await config.save()
        const root = mount(injector, () => <HighlightSettingsTab />)
        const settle = async () => {
            await new Promise(resolve => setTimeout(resolve, 10))
            flush()
        }
        const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent?.includes(text))!
        const upload = (text: string) => vi.spyOn(platform, 'startUpload').mockResolvedValueOnce([{
            getName: () => 'rules.yaml',
            getSize: () => text.length,
            readAll: async () => new TextEncoder().encode(text),
            cancel: () => null,
        } as any])
        const error = vi.spyOn(notifications, 'error')
        const info = vi.spyOn(notifications, 'info')

        upload('rules: nope')
        button('Import').click()
        await settle()
        expect(error).toHaveBeenLastCalledWith('Could not import rules.yaml', 'Expected a list of rules, or a mapping with a "rules" list')

        // One duplicate (kept as is), one new rule, one broken entry
        upload('rules:\n  - pattern: ERROR\n    background: "#0000ff"\n  - pattern: FAIL\n  - pattern: 42\n')
        vi.spyOn(platform, 'showMessageBox').mockResolvedValueOnce({ response: 0 })
        button('Import').click()
        await settle()
        expect(config.store.terminal.highlight.rules).toEqual([
            { pattern: 'ERROR', background: '#ff0000' },
            { pattern: 'WARN', background: '#ffff00' },
            { pattern: 'FAIL' },
        ])
        expect(error).toHaveBeenLastCalledWith('Imported 1 rule', 'Some rules were skipped:\nRule 3: "pattern" must be text')

        upload('[{"pattern": "ERROR", "background": "#0000ff"}]')
        vi.spyOn(platform, 'showMessageBox').mockResolvedValueOnce({ response: 1 })
        button('Import').click()
        await settle()
        expect(config.store.terminal.highlight.rules[0]).toEqual({ pattern: 'ERROR', background: '#0000ff' })
        expect(info).toHaveBeenLastCalledWith('Imported 1 rule')

        let written = ''
        const download = vi.spyOn(platform, 'startDownload').mockImplementation(async () => ({
            write: async (data: Uint8Array) => { written += new TextDecoder().decode(data) },
            close: () => null,
        } as any))
        expect(button('Export all')).toBeTruthy()
        button('Export all').click()
        await settle()
        expect(download).toHaveBeenLastCalledWith('highlighting.yaml', 0o644, expect.any(Number))
        expect(written).toContain('pattern: FAIL')

        root.querySelector<HTMLElement>('.highlight-rule input[aria-label="Select for export"]')!.click()
        await settle()
        written = ''
        button('Export 1 selected').click()
        await settle()
        expect(written).toContain('pattern: ERROR')
        expect(written).not.toContain('WARN')
    })

    it('LoginScriptsSettings adds and edits scripts through update()', async () => {
        const injector = await boot()
        const [options, setOptions] = createStore<LoginScriptsOptions>({ scripts: [] })
        const root = mount(injector, () => <LoginScriptsSettings options={options} update={fn => setOptions(fn)} />)
        const add = [...root.querySelectorAll('button')].find(b => b.textContent?.includes('New item'))!
        add.click()
        flush()
        expect(options.scripts).toHaveLength(1)
        const [expectInput, sendInput] = root.querySelectorAll<HTMLInputElement>('input')
        input(expectInput, 'login:')
        input(sendInput, 'root')
        flush()
        expect(options.scripts![0]).toMatchObject({ expect: 'login:', send: 'root' })
    })

    it('LoginScriptsSettings reorders scripts with the up/down buttons', async () => {
        const injector = await boot()
        const [options, setOptions] = createStore<LoginScriptsOptions>({
            scripts: [{ expect: 'a', send: '1' }, { expect: 'b', send: '2' }, { expect: 'c', send: '3' }],
        })
        const root = mount(injector, () => <LoginScriptsSettings options={options} update={fn => setOptions(fn)} />)
        const buttons = (label: string) => [...root.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)]
        const expects = () => [...root.querySelectorAll<HTMLInputElement>('input[placeholder="Expect"]')].map(x => x.value)

        expect(buttons('Move up').map(b => b.disabled)).toEqual([true, false, false])
        expect(buttons('Move down').map(b => b.disabled)).toEqual([false, false, true])

        buttons('Move up')[2].click()
        flush()
        expect(options.scripts!.map(x => x.expect)).toEqual(['a', 'c', 'b'])
        expect(expects()).toEqual(['a', 'c', 'b'])

        buttons('Move down')[0].click()
        flush()
        expect(options.scripts!.map(x => x.expect + x.send)).toEqual(['c3', 'a1', 'b2'])
        expect(expects()).toEqual(['c', 'a', 'b'])
        expect(buttons('Move up').map(b => b.disabled)).toEqual([true, false, false])
    })

    it('EnvironmentEditor emits on blur and on delete', async () => {
        const injector = await boot()
        const changes: Record<string, string>[] = []
        const root = mount(injector, () => <EnvironmentEditor value={{ FOO: '1' }} onChange={v => changes.push(v)} />)
        const inputs = root.querySelectorAll<HTMLInputElement>('input')
        expect(inputs[0].value).toBe('FOO')
        input(inputs[1], '2')
        flush()
        inputs[1].dispatchEvent(new Event('blur'))
        flush()
        expect(changes.at(-1)).toEqual({ FOO: '2' })
        root.querySelector<HTMLButtonElement>('.nf-fa-trash')!.closest('button')!.click()
        flush()
        expect(changes.at(-1)).toEqual({})
    })

    it('ColorSchemePreview renders the scheme colors', async () => {
        const injector = await boot()
        const scheme = {
            name: 'Test', foreground: '#ffffff', background: '#000000', cursor: '#ff0000',
            colors: Array.from({ length: 16 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`),
        }
        const root = mount(injector, () => <ColorSchemePreview scheme={scheme} />)
        const el = root.querySelector<HTMLElement>('.color-scheme-preview')!
        expect(el).toBeTruthy()
        expect(el.innerHTML).toContain('rgb(0, 0, 0)')
    })
})

describe('XTermFrontend.saveState', () => {
    it('reuses the serialized buffer until the terminal changes', async () => {
        const injector = await boot()
        const { XTermFrontend } = await import('../../plugins/tabby-terminal/src/frontends/xtermFrontend')
        const frontend = new XTermFrontend(injector)
        cleanup.push(() => frontend.destroy())
        const write = (data: string) => new Promise<void>(resolve => frontend.xterm.write(data, resolve))

        await write('hello\r\n')
        const first = frontend.saveState()
        expect(first).toContain('hello')
        const serialize = vi.spyOn(frontend['addons'].serialize, 'serialize')
        expect(frontend.saveState()).toBe(first)
        expect(serialize).not.toHaveBeenCalled()

        await write('world\r\n')
        expect(frontend.saveState()).toContain('world')
        frontend.clear()
        frontend.saveState()
        frontend.xterm.resize(100, 30)
        frontend.saveState()
        expect(serialize).toHaveBeenCalledTimes(3)
    })
})

describe('XTermFrontend Windows IME', () => {
    // Runs xterm 6's own _keyDown, which calls the custom key handler before CompositionHelper.keydown
    async function setup (platform: Platform) {
        const injector = await boot()
        const { XTermFrontend } = await import('../../plugins/tabby-terminal/src/frontends/xtermFrontend')
        const frontend = new XTermFrontend(injector)
        cleanup.push(() => frontend.destroy())
        frontend['hostApp'] = { platform } as HostAppService
        const core = frontend['xtermCore']
        const compositionKeyDown = vi.fn(() => false)
        core._compositionHelper = { keydown: compositionKeyDown }
        const pushKeyEvent = vi.spyOn(injector.get(HotkeysService), 'pushKeyEvent')
        const keyDown = (init: KeyboardEventInit & { keyCode: number }) => {
            core._keyDownSeen = false
            const event = new KeyboardEvent('keydown', init)
            Object.defineProperty(event, 'keyCode', { value: init.keyCode })
            core._keyDown(event)
            return core._keyDownSeen as boolean
        }
        return { keyDown, compositionKeyDown, pushKeyEvent }
    }

    it('drops the keyCode 252 keydown a Windows IME synthesizes mid-composition', async () => {
        const t = await setup(Platform.Windows)
        expect(t.keyDown({ key: 'Unidentified', keyCode: 252, isComposing: true })).toBe(true)
        expect(t.compositionKeyDown).not.toHaveBeenCalled()
        expect(t.pushKeyEvent).not.toHaveBeenCalled()
    })

    it('lets every other keydown reach the composition helper', async () => {
        const t = await setup(Platform.Windows)
        t.keyDown({ key: 'Unidentified', keyCode: 252, isComposing: false })
        t.keyDown({ key: 'Process', keyCode: 229, isComposing: true })
        t.keyDown({ key: 'Enter', keyCode: 13, isComposing: true })
        expect(t.compositionKeyDown).toHaveBeenCalledTimes(3)

        const mac = await setup(Platform.macOS)
        mac.keyDown({ key: 'Unidentified', keyCode: 252, isComposing: true })
        expect(mac.compositionKeyDown).toHaveBeenCalledTimes(1)
    })
})

describe('SearchPanel Enter handling', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    async function setup () {
        const injector = await boot()
        vi.useFakeTimers()
        const findPrevious = vi.fn(() => ({ resultCount: 2 }))
        const tab = {
            frontend: { findPrevious, findNext: vi.fn(() => ({ resultCount: 2 })) },
            pendingSearchText: 'foo',
            searchFocusRequested$: new Subject<string|null>(),
        }
        const root = mount(injector, () => <SearchPanel tab={tab as any} onClose={() => null} />)
        vi.advanceTimersByTime(1000)   // the debounced search for the initial text
        findPrevious.mockClear()
        const input = root.querySelector<HTMLInputElement>('.search-input')!
        const key = (type: 'keydown'|'keyup') => input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true }))
        return { input, findPrevious, key }
    }

    it('searches once on a tap', async () => {
        const t = await setup()
        t.key('keydown')
        vi.advanceTimersByTime(100)
        t.key('keyup')
        expect(t.findPrevious).toHaveBeenCalledTimes(1)
    })

    it('searches when Enter is released after the hold delay but before the first repeat', async () => {
        const t = await setup()
        t.key('keydown')
        vi.advanceTimersByTime(450)
        t.key('keyup')
        expect(t.findPrevious).toHaveBeenCalledTimes(1)
    })

    it('does not search again on release after repeating', async () => {
        const t = await setup()
        t.key('keydown')
        vi.advanceTimersByTime(750)
        expect(t.findPrevious).toHaveBeenCalledTimes(3)
        t.key('keyup')
        vi.advanceTimersByTime(500)
        expect(t.findPrevious).toHaveBeenCalledTimes(3)
    })

    it('does not search when the input loses focus mid-press', async () => {
        const t = await setup()
        t.key('keydown')
        vi.advanceTimersByTime(450)
        t.input.dispatchEvent(new FocusEvent('blur'))
        t.key('keyup')
        vi.advanceTimersByTime(500)
        expect(t.findPrevious).not.toHaveBeenCalled()
    })
})

describe('XTermFrontend Alt+arrow', () => {
    async function altArrow (platform: Platform, altArrowIsMeta?: boolean) {
        const injector = await boot()
        if (altArrowIsMeta !== undefined) {
            injector.get(ConfigService).store.terminal.altArrowIsMeta = altArrowIsMeta
        }
        const { XTermFrontend } = await import('../../plugins/tabby-terminal/src/frontends/xtermFrontend')
        const frontend = new XTermFrontend(injector)
        cleanup.push(() => frontend.destroy())
        frontend['hostApp'] = { platform } as HostAppService
        const core = frontend['xtermCore']
        // The terminal isn't opened: stub what _keyDown touches in the DOM
        core._compositionHelper = { keydown: () => true }
        core.updateCursorStyle = () => null
        core._showCursor = () => null
        const sent: string[] = []
        frontend.input$.subscribe(data => sent.push(new TextDecoder().decode(data)))
        for (const [key, keyCode] of [['ArrowLeft', 37], ['ArrowRight', 39]] as const) {
            const event = new KeyboardEvent('keydown', { key, altKey: true })
            Object.defineProperty(event, 'keyCode', { value: keyCode })
            core._keyDown(event)
        }
        return sent
    }

    it('sends word jumps by default', async () => {
        expect(await altArrow(Platform.Linux)).toEqual(['\x1b[1;5D', '\x1b[1;5C'])
        expect(await altArrow(Platform.macOS)).toEqual(['\x1bb', '\x1bf'])
    })

    it('sends Meta-modified arrows when altArrowIsMeta is on', async () => {
        expect(await altArrow(Platform.Linux, true)).toEqual(['\x1b[1;3D', '\x1b[1;3C'])
        expect(await altArrow(Platform.macOS, true)).toEqual(['\x1b[1;3D', '\x1b[1;3C'])
    })
})

describe('HotkeysService wheel hotkeys', () => {
    function wheel (time: number, deltaY: number, init: WheelEventInit = { ctrlKey: true }) {
        const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, ...init })
        Object.defineProperty(event, 'timeStamp', { value: time })
        document.body.dispatchEvent(event)
        return event
    }

    async function setup () {
        const injector = await boot()
        const config = injector.get(ConfigService)
        config.store.hotkeys['zoom-in'] = ['Ctrl-WheelUp']
        config.store.hotkeys['zoom-out'] = ['Ctrl-WheelDown']
        const hotkeys: string[] = []
        const sub = injector.get(HotkeysService).hotkey$.subscribe(h => hotkeys.push(h))
        cleanup.push(() => sub.unsubscribe())
        // The service starts listening once it has read the hotkey descriptions
        await new Promise(resolve => setTimeout(resolve, 0))
        return hotkeys
    }

    it('zooms once per mouse wheel notch and claims the event', async () => {
        const hotkeys = await setup()
        const events = [wheel(1000, -100), wheel(1050, -100), wheel(1500, 100)]
        expect(hotkeys).toEqual(['zoom-in', 'zoom-out'])
        expect(events.map(e => e.defaultPrevented)).toEqual([true, true, true])
        expect(wheel(2000, -100, {}).defaultPrevented).toBe(false)
    })

    it('damps a fast pinch that arrives as many small Ctrl+wheel events', async () => {
        const hotkeys = await setup()
        for (let i = 0; i < 60; i++) {
            wheel(1000 + i * 8, -10)
        }
        // 480 ms of gesture: the first event, then at most one step per interval
        expect(hotkeys.length).toBeGreaterThan(1)
        expect(hotkeys.length).toBeLessThanOrEqual(5)
    })
})
