import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { lastValueFrom } from 'rxjs'
import { AppShell, Backend, ConfigService, Injectable, Injector, ProfileProvider, bootstrapPlugins, definePlugin, type PluginInfo } from 'tabby-core'
import { SettingsCommandProvider } from 'tabby-settings'
import { BOOTSTRAP_DATA, type BootstrapData } from '../../../frontend/src/boot/boot'
import { builtinPlugins } from '../../../frontend/src/builtins'
import { CONFIG_STORAGE_KEY, browserBackend, browserPlatformPlugin } from '../../../frontend/src/platform/browser'
import { PluginManagerService } from './services/pluginManager.service'

function info (name: string, version: string, extra: Partial<PluginInfo> = {}): PluginInfo {
    return { name, packageName: `tabby-${name}`, version, description: `${name} plugin`, author: 'someone', isBuiltin: false, isLegacy: false, ...extra }
}

/** The browser backend with a fake npm registry behind `plugins` */
function mockBackend (calls: string[]): Backend {
    const registry = [info('docker', '1.2.0'), info('quick-cmds', '2.0.0'), info('weather', '0.3.0')]
    const backend = Object.create(browserBackend)
    backend.plugins = {
        listInstalled: async () => [],
        search: async (query: string) => {
            calls.push(`search:${query}`)
            return registry.filter(x => x.name.includes(query))
        },
        install: async (name: string, version: string) => { calls.push(`install:${name}@${version}`) },
        uninstall: async (name: string) => { calls.push(`uninstall:${name}`) },
    }
    return backend
}

@Injectable()
class DockerService { }

/** A loaded third-party plugin */
const dockerPlugin = definePlugin({ id: 'tabby-docker', providers: [{ provide: DockerService, useClass: DockerService }] })

async function boot (calls: string[], config = '', backend = mockBackend(calls)): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\n' + config)
    const data: BootstrapData = {
        config: {}, executable: '', isMainWindow: true, windowID: 1, userPluginsPath: '/plugins',
        installedPlugins: [
            info('core', '9.8.7', { packageName: 'tabby-core', isBuiltin: true, author: 'Tabby Developers' }),
            info('ssh', '9.8.7', { packageName: 'tabby-ssh', isBuiltin: true, author: 'Tabby Developers' }),
            info('docker', '1.0.0'),
        ],
    }
    const { injector } = await bootstrapPlugins([...builtinPlugins(browserPlatformPlugin), dockerPlugin], {
        providers: [
            { provide: BOOTSTRAP_DATA, useValue: data },
            { provide: Backend, useValue: backend },
        ],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    return injector
}

async function until<T> (fn: () => T|null|undefined|false, what: string): Promise<T> {
    for (let i = 0; i < 100; i++) {
        flush()
        const v = fn()
        if (v) {
            return v
        }
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error(`Timed out waiting for ${what}`)
}

function click (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

const header = (name: string) => document.querySelector(`[data-plugin="${name}"]`)?.closest('button') as HTMLElement|null ?? null

beforeEach(() => localStorage.clear())
afterEach(() => { document.body.innerHTML = '' })

describe('plugin manager page', () => {
    it('searches, installs, uninstalls and disables plugins through the Backend', async () => {
        const calls: string[] = []
        const injector = await boot(calls)
        const config = injector.get(ConfigService)
        const manager = injector.get(PluginManagerService)
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <AppShell injector={injector} />, root)
        injector.get(SettingsCommandProvider).open('plugins')

        // available list: installed ones are hidden
        await until(() => header('weather'), 'available plugins')
        expect(header('docker')).toBeNull()
        expect(calls).toEqual(['search:'])

        const search = root.querySelector<HTMLInputElement>('[data-testid="search-available"]')!
        search.value = 'quick'
        search.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await until(() => !header('weather') && header('quick-cmds'), 'filtered results')
        expect(calls).toEqual(['search:', 'search:quick'])

        click(header('quick-cmds')!)
        const install = await until(() => root.querySelector<HTMLButtonElement>('[data-testid="install"]'), 'install button')
        install.click()
        await until(() => manager.installedPlugins.some(x => x.name === 'quick-cmds'), 'installed')
        expect(calls).toContain('install:tabby-quick-cmds@2.0.0')
        await until(() => root.querySelector('.restart-button'), 'restart prompt')

        // installed tab: third-party plugins only; upgrade offer for docker 1.0.0 → 1.2.0, uninstall, disable
        click(Array.from(root.querySelectorAll('[role=tab]')).find(x => x.textContent === 'Installed')!)
        await until(() => header('docker')?.textContent?.includes('Upgrade to 1.2.0'), 'upgrade offer')
        expect(header('core')).toBeNull()
        click(header('docker')!)
        const uninstall = await until(() => root.querySelector<HTMLButtonElement>('[data-testid="uninstall"]'), 'uninstall button')
        uninstall.click()
        await until(() => !manager.installedPlugins.some(x => x.name === 'docker'), 'uninstalled')
        expect(calls).toContain('uninstall:tabby-docker')

        click(header('quick-cmds')!)
        const disable = await until(() => root.querySelector<HTMLButtonElement>('[data-testid="disable"]'), 'disable button')
        disable.click()
        await until(() => localStorage.getItem(CONFIG_STORAGE_KEY)?.includes('quick-cmds'), 'blacklist saved')
        expect(config.store.pluginBlacklist).toContain('quick-cmds')
        await until(() => root.querySelector('[data-testid="enable"]'), 'enable button')

        dispose()
        injector.destroy()
    })

    it('says when a search fails or finds nothing', async () => {
        const backend = mockBackend([])
        const search = backend.plugins.search
        backend.plugins.search = async query => {
            if (!query) {
                throw new Error('registry unreachable')
            }
            return search(query)
        }
        const injector = await boot([], '', backend)
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <AppShell injector={injector} />, root)
        injector.get(SettingsCommandProvider).open('plugins')
        await until(() => root.textContent?.includes('registry unreachable'), 'search error')

        const input = root.querySelector<HTMLInputElement>('[data-testid="search-available"]')!
        const type = (value: string) => {
            input.value = value
            input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        }
        type('nonsense')
        await until(() => root.textContent?.includes('No plugins found'), 'empty result')
        expect(root.textContent).not.toContain('registry unreachable')
        type('weather')
        await until(() => header('weather') && !root.textContent?.includes('No plugins found'), 'result')
        dispose()
        injector.destroy()
    })

    it('explains that plugins need the desktop app where the backend has none', async () => {
        const injector = await boot([], '', browserBackend)
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <AppShell injector={injector} />, root)
        injector.get(SettingsCommandProvider).open('plugins')
        await until(() => root.textContent?.includes('Plugins can only be installed in the desktop app.'), 'explanation')
        expect(root.querySelector('[data-testid="search-available"]')).toBeNull()
        expect(root.textContent).not.toContain('Plugins folder')
        expect(header('core')).not.toBeNull()
        dispose()
        injector.destroy()
    })

    it('refuses disallowed packages and invalid versions', async () => {
        const calls: string[] = []
        const injector = await boot(calls)
        const manager = injector.get(PluginManagerService)
        await expect(manager.installPlugin(info('fig', '1.0.0'))).rejects.toThrow(/disallowed/)
        await expect(manager.installPlugin(info('x', 'latest'))).rejects.toThrow(/invalid version/)
        await expect(manager.installPlugin({ ...info('x', '1.0.0'), packageName: 'evil' })).rejects.toThrow(/disallowed/)
        expect(calls.filter(x => x.startsWith('install'))).toEqual([])
        injector.destroy()
    })

    it('lists built-in plugins in their own tab, without disable or uninstall', async () => {
        const injector = await boot([], 'pluginBlacklist: [core, docker]\n')
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <AppShell injector={injector} />, root)
        injector.get(SettingsCommandProvider).open('plugins')
        await until(() => root.querySelector('[role=tab]'), 'tabs')

        click(Array.from(root.querySelectorAll('[role=tab]')).find(x => x.textContent === 'Built-in')!)
        await until(() => header('core') && header('ssh'), 'built-in list')
        expect(header('docker')).toBeNull()
        // a built-in name left in pluginBlacklist is ignored
        expect(header('core')!.textContent).not.toContain('Disabled')
        click(header('core')!)
        await until(() => header('core')?.getAttribute('aria-expanded') === 'true', 'core expanded')
        const coreItem = header('core')!.closest('.tabby-accordion-item')!
        expect(coreItem.textContent).toContain('9.8.7')
        expect(coreItem.textContent).toContain('Tabby Developers')
        expect(coreItem.querySelector('[data-testid="disable"], [data-testid="enable"], [data-testid="uninstall"]')).toBeNull()

        click(Array.from(root.querySelectorAll('[role=tab]')).find(x => x.textContent === 'Installed')!)
        await until(() => header('docker') && !header('core'), 'installed list')
        expect(header('docker')!.textContent).toContain('Disabled')
        dispose()
        injector.destroy()
    })

    it('never disables built-in plugins through pluginBlacklist', async () => {
        const injector = await boot([], 'pluginBlacklist: [local, ssh, docker]\n')
        const config = injector.get(ConfigService)
        const providers = injector.get<ProfileProvider<any>[]>(ProfileProvider as any)
        expect(providers.length).toBeGreaterThan(1)
        expect(config.enabledServices(providers)).toEqual(providers)
        expect(config.enabledServices([injector.get(DockerService)])).toEqual([])

        // re-enabling a third-party plugin also drops the stale built-in names
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <AppShell injector={injector} />, root)
        injector.get(SettingsCommandProvider).open('plugins')
        await until(() => root.querySelector('[role=tab]'), 'tabs')
        click(Array.from(root.querySelectorAll('[role=tab]')).find(x => x.textContent === 'Installed')!)
        await until(() => header('docker'), 'installed list')
        click(header('docker')!)
        const enable = await until(() => root.querySelector<HTMLButtonElement>('[data-testid="enable"]'), 'enable button')
        enable.click()
        await until(() => !config.store.pluginBlacklist.includes('docker'), 'enabled')
        expect([...config.store.pluginBlacklist]).toEqual(['local'])
        expect(config.enabledServices([injector.get(DockerService)])).toHaveLength(1)
        dispose()
        injector.destroy()
    })
})
