import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject, lastValueFrom } from 'rxjs'
import {
    Backend, ConfigService, HostAppService, ModalHost, NotificationsService, Platform, PlatformService, ProfilesService, bootstrapPlugins,
    corePlugin,
} from 'tabby-core'
import { mount, settle, keydown } from '../../../../plugins/tabby-core/src/ui/test-utils'
import {
    TabbyWebSettingsTab, TabbyWebSettingsTabProvider, WEB_CONNECTOR, WebBackend, WebPlatformService, createWebPlatform, detectConfigPlatform, resolveWebConnector,
    type WebConnector, type WebConnectorSocket,
} from './index'

function fakeConnector (config = 'enableWelcomeTab: false\n'): WebConnector & { saved: string[] } {
    const saved: string[] = []
    return {
        saved,
        loadConfig: async () => config,
        saveConfig: async (content: string) => {
            saved.push(content)
        },
        getAppVersion: () => '1.2.3-web',
    }
}

function fakeSocket () {
    const socket = {
        connect$: new Subject<void>(),
        data$: new Subject<Uint8Array>(),
        error$: new Subject<any>(),
        close$: new Subject<void>(),
        written: [] as Uint8Array[],
        closed: false,
        connectedTo: null as null|{ host: string, port: number },
        async connect (options: { host: string, port: number }) {
            this.connectedTo = options
        },
        write (data: Uint8Array) {
            this.written.push(data)
        },
        close () {
            this.closed = true
        },
    }
    return socket satisfies WebConnectorSocket
}

afterEach(() => {
    document.body.innerHTML = ''
    delete (window as any).__connector__
})

describe('resolveWebConnector', () => {
    it('returns a connector the page already set', async () => {
        const connector = fakeConnector()
        ;(window as any).__connector__ = connector
        expect(await resolveWebConnector()).toBe(connector)
    })

    it('asks the parent page and waits for connector-ready', async () => {
        const connector = fakeConnector()
        const listeners: ((e: MessageEvent) => void)[] = []
        const parent = {
            postMessage: vi.fn((message: string) => {
                expect(message).toBe('request-connector')
                setTimeout(() => {
                    fakeWindow.__connector__ = connector
                    listeners.forEach(l => l(new MessageEvent('message', { data: 'connector-ready' })))
                }, 5)
            }),
        }
        const fakeWindow: any = {
            parent,
            addEventListener: (_: string, l: any) => listeners.push(l),
            removeEventListener: vi.fn(),
        }
        expect(await resolveWebConnector({ window: fakeWindow })).toBe(connector)
        expect(parent.postMessage).toHaveBeenCalledOnce()
    })

    it('talks to a page on another origin through the port it sends', async () => {
        const listeners: ((e: any) => void)[] = []
        // The page's end: answers like bridge/src/remote.ts
        const received: any[] = []
        const port: any = {
            onmessage: null,
            postMessage (message: any) {
                received.push(message)
                const reply = (data: any) => queueMicrotask(() => port.onmessage?.({ data }))
                if (message.call === 'loadConfig') {
                    reply({ id: message.id, result: 'from the page' })
                } else if (message.call === 'hostActions') {
                    reply({ id: message.id, result: '["configs","logout"]' })
                } else if (message.call === 'sharedProfiles') {
                    reply({ id: message.id, result: '[{"id":"shared:1"}]' })
                } else if (message.call === 'hostAction') {
                    reply({ id: message.id })
                } else if (message.call === 'connect') {
                    reply({ id: message.id })
                    reply({ socket: message.socket, event: 'connect' })
                    reply({ socket: message.socket, event: 'data', data: new Uint8Array([7]) })
                    reply({ socket: message.socket, event: 'close' })
                }
            },
        }
        const parent = {
            postMessage: vi.fn(() => {
                setTimeout(() => {
                    listeners.forEach(l => l({ data: 'connector-ready', ports: [port], source: parent }))
                    port.onmessage?.({ data: { _: 'hello', version: '9.9.9' } })
                }, 5)
            }),
        }
        const fakeWindow: any = { parent, addEventListener: (_: string, l: any) => listeners.push(l), removeEventListener: vi.fn() }
        const connector = await resolveWebConnector({ window: fakeWindow })
        expect(fakeWindow.__connector__).toBe(connector)
        expect(connector.getAppVersion()).toBe('9.9.9')
        expect(await connector.loadConfig()).toBe('from the page')
        const socket = connector.createSocket!()
        const events: string[] = []
        socket.connect$.subscribe(() => events.push('connect'))
        socket.data$.subscribe(d => events.push(`data ${[...d]}`))
        socket.close$.subscribe(() => events.push('close'))
        await socket.connect({ host: 'example.com', port: 22 })
        socket.write(new Uint8Array([1]))
        await new Promise(r => setTimeout(r, 5))
        expect(events).toEqual(['connect', 'data 7', 'close'])
        expect(received.map(m => m.call)).toEqual(['loadConfig', 'createSocket', 'connect', 'write'])
        expect(await connector.getHostActions!()).toEqual(['configs', 'logout'])
        expect(await connector.getSharedProfiles!()).toEqual([{ id: 'shared:1' }])
        await connector.runHostAction!('logout')
        expect(received.at(-1)).toMatchObject({ call: 'hostAction', action: 'logout' })
    })

    it('rejects when no connector arrives', async () => {
        await expect(resolveWebConnector({ timeout: 20 })).rejects.toThrow(/connector/)
    })
})

describe('WebBackend', () => {
    it('reads and writes the config through the connector', async () => {
        const connector = fakeConnector('a: 1\n')
        const backend = new WebBackend(connector)
        expect(await backend.config.read()).toBe('a: 1\n')
        await backend.config.write('a: 2\n')
        expect(connector.saved).toEqual(['a: 2\n'])
        expect((await backend.system.appInfo()).version).toBe('1.2.3-web')
        await expect(backend.streams.openPty({} as any)).rejects.toThrow(/not supported|Local terminals/i)
    })

    it('opens TCP connections through connector sockets', async () => {
        const socket = fakeSocket()
        const backend = new WebBackend({ ...fakeConnector(), createSocket: () => socket })
        const connecting = backend.streams.openTcp({ host: 'example.org', port: 23 })
        expect(socket.connectedTo).toEqual({ host: 'example.org', port: 23 })
        socket.connect$.next()
        const stream = await connecting
        const output: string[] = []
        const events: string[] = []
        stream.output$.subscribe(data => output.push(new TextDecoder().decode(data)))
        stream.events$.subscribe(e => events.push(e.event))
        socket.data$.next(new TextEncoder().encode('hello'))
        await stream.write(new TextEncoder().encode('hi'))
        expect(output).toEqual(['hello'])
        expect(new TextDecoder().decode(socket.written[0])).toBe('hi')
        await stream.close()
        expect(socket.closed).toBe(true)
        expect(events).toEqual(['closed'])
    })

    it('rejects a connection when the socket errors', async () => {
        const socket = fakeSocket()
        const backend = new WebBackend({ ...fakeConnector(), createSocket: () => socket })
        const connecting = backend.streams.openTcp({ host: 'example.org', port: 23 })
        socket.error$.next(new Error('refused'))
        await expect(connecting).rejects.toThrow('refused')
    })

    it('ends the stream when the gateway closes the socket', async () => {
        const socket = fakeSocket()
        const backend = new WebBackend({ ...fakeConnector(), createSocket: () => socket })
        const connecting = backend.streams.openTcp({ host: 'example.org', port: 23 })
        socket.connect$.next()
        const stream = await connecting
        const events: string[] = []
        stream.events$.subscribe(e => events.push(e.event))
        socket.close$.next()
        expect(events).toEqual(['closed'])
    })
})

describe('detectConfigPlatform', () => {
    it('maps user agents to config platforms', () => {
        expect(detectConfigPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(Platform.Windows)
        expect(detectConfigPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe(Platform.macOS)
        expect(detectConfigPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe(Platform.Linux)
    })
})

describe('web platform plugin', () => {
    async function bootWeb (connector = fakeConnector()) {
        const { plugin, backend } = createWebPlatform(connector)
        const { injector } = await bootstrapPlugins([corePlugin, plugin], {
            providers: [{ provide: 'BOOTSTRAP_DATA', useValue: {
                config: {}, executable: 'web', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '',
            } }],
        })
        return { injector, backend, connector }
    }

    it('boots core with the connector as config storage', async () => {
        const connector = fakeConnector('enableWelcomeTab: false\nappearance:\n  tabsLocation: bottom\n')
        const { injector, backend } = await bootWeb(connector)
        expect(injector.get(Backend)).toBe(backend)
        expect(injector.get(PlatformService)).toBeInstanceOf(WebPlatformService)
        expect(injector.get(HostAppService).platform).toBe(Platform.Web)
        const config = injector.get(ConfigService)
        await lastValueFrom(config.ready$)
        expect(config.store.appearance.tabsLocation).toBe('bottom')
        expect(config.store.web.preventAccidentalTabClosure).toBe(false)
        config.store.appearance.tabsLocation = 'left'
        await config.save()
        expect(connector.saved.at(-1)).toContain('tabsLocation: left')
        injector.destroy()
    })

    it('lists the profiles the server shares, asking once unless that failed', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const getSharedProfiles = vi.fn()
            .mockRejectedValueOnce(new Error('HTTP 500'))
            .mockResolvedValue([
                { id: 'shared:1', type: 'ssh', name: 'Bastion', options: { host: 'b' } },
                { id: 'shared:2', type: 'telnet', name: 'Switch', options: { host: 's', inputMode: 'local-echo' } },
            ])
        const { injector, connector } = await bootWeb({ ...fakeConnector(), getSharedProfiles })
        const profiles = injector.get(ProfilesService)
        await lastValueFrom(injector.get(ConfigService).ready$)
        const shared = async () => (await profiles.getProfiles()).filter(p => p.group === 'Shared')
        // The first request fails, whether booting made it or this does
        await shared()
        const found = await shared()
        expect(found).toEqual([
            { id: 'shared:1', type: 'ssh', name: 'Bastion', icon: 'nf nf-fa-desktop', options: { host: 'b', user: '' }, group: 'Shared', isBuiltin: true },
            { id: 'shared:2', type: 'telnet', name: 'Switch', icon: 'nf nf-fa-network_wired', options: { host: 's', inputMode: 'local-echo', outputNewlines: 'crlf' }, group: 'Shared', isBuiltin: true },
        ])
        found[0]!.options!.host = 'changed'
        expect((await shared())[0]!.options!.host).toBe('b')
        expect(getSharedProfiles).toHaveBeenCalledTimes(2)
        await injector.get(ConfigService).save()
        expect(connector.saved.join()).not.toContain('Bastion')
        injector.destroy()
        warn.mockRestore()
    })

    it('opens only web, mail and ftp links', async () => {
        const { injector } = await bootWeb()
        const platform = injector.get(PlatformService)
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        for (const url of ['javascript:1/%0Aalert%281%29', 'JavaScript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd']) {
            await platform.openExternal(url)
        }
        expect(open).not.toHaveBeenCalled()
        await platform.openExternal('https://example.org/a?b=1')
        await platform.openExternal('mailto:a@example.org')
        await platform.openExternal('ftp://example.org/f')
        expect(open.mock.calls.map(c => c[0])).toEqual(['https://example.org/a?b=1', 'mailto:a@example.org', 'ftp://example.org/f'])
        vi.restoreAllMocks()
        injector.destroy()
    })

    it('says to paste with the browser when the clipboard cannot be read', async () => {
        const { injector } = await bootWeb()
        const platform = injector.get(PlatformService)
        const error = vi.spyOn(injector.get(NotificationsService), 'error').mockImplementation(() => {})
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const readText = vi.fn(async () => 'pasted')
        vi.stubGlobal('navigator', { clipboard: { readText }, userAgent: 'X11; Linux' })
        expect(await platform.readClipboard()).toBe('pasted')
        expect(error).not.toHaveBeenCalled()

        readText.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
        expect(await platform.readClipboard()).toBe('')
        expect(error).toHaveBeenCalledWith('The browser did not allow reading the clipboard', 'Paste with Ctrl+V instead')
        vi.stubGlobal('navigator', { clipboard: { readText }, userAgent: 'Macintosh; Intel Mac OS X 14_0' })
        await platform.readClipboard()
        expect(error).toHaveBeenLastCalledWith('The browser did not allow reading the clipboard', 'Paste from the browser\'s Edit menu instead')
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
        injector.destroy()
    })

    it('shows message boxes as modals and returns the pressed button', async () => {
        const { injector } = await bootWeb()
        const { container, dispose } = mount(() => <ModalHost />, [], injector)
        const platform = injector.get(PlatformService)

        const first = platform.showMessageBox({ type: 'warning', message: 'Close?', detail: 'Really', buttons: ['Close', 'Keep'], defaultId: 0, cancelId: 1 })
        await settle(10)
        expect(document.querySelector('.confirm-message')!.textContent).toBe('Close?')
        expect(document.querySelector('.confirm-detail')!.textContent).toBe('Really')
        const buttons = [...document.querySelectorAll<HTMLButtonElement>('.confirm-modal button')]
        expect(buttons.map(b => b.textContent)).toEqual(['Close', 'Keep'])
        expect(buttons[0].hasAttribute('data-autofocus')).toBe(true)
        buttons[1].click()
        expect(await first).toEqual({ response: 1 })

        const second = platform.showMessageBox({ type: 'warning', message: 'Again', buttons: ['A', 'B', 'C'], defaultId: 2 })
        await settle(10)
        const focused = document.querySelector<HTMLButtonElement>('.confirm-modal button[data-autofocus]')!
        expect(focused.textContent).toBe('C')
        focused.click()
        expect(await second).toEqual({ response: 2 })

        const third = platform.showMessageBox({ type: 'warning', message: 'Esc', buttons: ['A', 'B'], cancelId: 0 })
        await settle(10)
        keydown(document.activeElement ?? document.body, 'Escape')
        expect(await third).toEqual({ response: 0 })

        dispose()
        container.remove()
    })
})

describe('Tabby Web settings tab', () => {
    it('offers the page controls and runs the one clicked', async () => {
        const ran: string[] = []
        const connector = {
            ...fakeConnector(),
            getHostActions: async () => ['configs', 'settings', 'logout'] as const,
            runHostAction: async (action: string) => { ran.push(action) },
        }
        const { container, dispose } = mount(() => <TabbyWebSettingsTab />, [{ provide: WEB_CONNECTOR, useValue: connector }])
        await settle()
        const buttons = [...container.querySelectorAll('button')]
        expect(buttons.map(b => b.textContent)).toEqual(['Manage configs', 'Account settings', 'Log out'])
        buttons[2]!.click()
        await settle()
        expect(ran).toEqual(['logout'])
        dispose()
    })

    it('is only registered when the page can run host actions', () => {
        const providers = (c: WebConnector) => createWebPlatform(c).plugin.providers ?? []
        const hasTab = (c: WebConnector) => providers(c).some((p: any) => p.useClass === TabbyWebSettingsTabProvider)
        expect(hasTab(fakeConnector())).toBe(false)
        expect(hasTab({ ...fakeConnector(), getHostActions: async () => [], runHostAction: async () => {} })).toBe(true)
    })
})

describe('WebHostWindow', () => {
    afterEach(() => history.replaceState(null, '', '/'))

    it('lays out as fullscreen under ?kiosk', async () => {
        const { WebHostWindow } = await import('./index')
        const config = { store: {} } as unknown as ConfigService
        const translate = { instant: (s: string) => s } as any
        expect(new WebHostWindow(config, translate).isFullscreen).toBe(false)
        history.replaceState(null, '', '/terminal?kiosk')
        expect(new WebHostWindow(config, translate).isFullscreen).toBe(true)
    })
})
