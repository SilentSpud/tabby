import { describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import { Backend, ConfigService, PlatformService, bootstrapPlugins, corePlugin } from 'tabby-core'
import { TerminalColorSchemeProvider, TerminalDecorator } from 'tabby-terminal'
import { createWebPlatform } from 'tabby-web'
import linkifierPlugin, { IPHandler, LinkHandler, URLHandler, UnixFileHandler, WindowsFileHandler, dispatchLink } from './index'
import colorSchemesPlugin, { ColorSchemes } from '../../tabby-community-color-schemes/src/index'
import { LinkHighlighterDecorator } from './decorator'

// tabby-terminal's provider tokens only: its frontends pull in xterm addons
// that Vitest cannot resolve yet (@xterm/addon-ligatures ships ESM only)
vi.mock('tabby-terminal', async () => {
    const { definePlugin } = await import('tabby-core')
    class TerminalDecorator { }
    class TerminalColorSchemeProvider { }
    class XTermFrontend { }
    return {
        default: definePlugin({ id: 'tabby-terminal', providers: [] }),
        TerminalDecorator,
        TerminalColorSchemeProvider,
        XTermFrontend,
    }
})

async function boot () {
    const { plugin } = createWebPlatform({
        loadConfig: async () => 'enableWelcomeTab: false\n',
        saveConfig: async () => undefined,
        getAppVersion: () => 'test',
    })
    const { injector } = await bootstrapPlugins([corePlugin, plugin, linkifierPlugin, colorSchemesPlugin], {
        providers: [{ provide: 'BOOTSTRAP_DATA', useValue: {
            config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '',
        } }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    return injector
}

describe('linkifier and community colour schemes as plugins', () => {
    it('register their providers next to tabby-terminal', async () => {
        const injector = await boot()
        expect(injector.getAll(TerminalDecorator).some(x => x instanceof LinkHighlighterDecorator)).toBe(true)
        const handlers = injector.getAll(LinkHandler)
        expect(handlers.map(x => x.constructor)).toEqual([URLHandler, IPHandler, UnixFileHandler, WindowsFileHandler])
        expect(injector.get(ConfigService).store.clickableLinks.modifier).toBe(null)

        const provider = injector.getAll(TerminalColorSchemeProvider).find(x => x instanceof ColorSchemes)!
        const schemes = await provider.getSchemes()
        expect(schemes.length).toBeGreaterThan(150)
        expect(schemes.find(x => x.name === 'Dracula')?.colors).toHaveLength(16)
        injector.destroy()
    })

    it('opens URLs, IPs and existing files through the platform', async () => {
        const injector = await boot()
        const platform = injector.get(PlatformService)
        const opened: string[] = []
        vi.spyOn(platform, 'openExternal').mockImplementation(async url => {
            opened.push(url)
        })
        const backend = injector.get(Backend)
        vi.spyOn(backend.fs, 'exists').mockImplementation(async path => path === '/etc/hosts' || path === 'C:\\x\\y.txt')
        vi.spyOn(backend.system, 'osInfo').mockResolvedValue({ homedir: '/home/me' } as any)
        const handlers = injector.getAll(LinkHandler)

        expect(await dispatchLink(handlers, 'https://example.org/a?b=1')).toBe(true)
        expect(await dispatchLink(handlers, '10.0.0.1')).toBe(true)
        expect(await dispatchLink(handlers, '/etc/hosts')).toBe(true)
        expect(await dispatchLink(handlers, '/etc/missing')).toBe(false)
        expect(await dispatchLink(handlers, '"C:\\x\\y.txt"')).toBe(true)
        expect(opened).toEqual(['https://example.org/a?b=1', 'http://10.0.0.1', 'file:///etc/hosts', 'file://C:\\x\\y.txt'])
        injector.destroy()
    })
})
