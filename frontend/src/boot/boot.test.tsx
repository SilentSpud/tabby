import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { AppShell, Injectable, ROOT_COMPONENT, definePlugin, useService, type PluginDefinition } from 'tabby-core'
import type { BootBackend, InstalledPlugin } from './backend'
import { BOOTSTRAP_DATA, boot, parseConfig, type BootstrapData } from './boot'
import { checkSharedVersions, pluginEntry, pluginFileUrl, selectThirdPartyPlugins } from './discovery'
import { SHARED_GLOBAL, buildImportMap, registerSharedModule, shimModuleSource } from './importMap'
import { loadThirdPartyPlugins, type ModuleImporter } from './loader'
import { pickLanguage, jsonLoader, AVAILABLE_LOCALES } from './locale'

afterEach(() => {
    document.body.innerHTML = ''
    delete (globalThis as any).safeModeReason
})

const pkg = (name: string, extra: Partial<InstalledPlugin> = {}, keywords = ['tabby-plugin']): InstalledPlugin => ({
    name,
    version: '1.0.0',
    info: { name, version: '1.0.0', keywords, module: 'dist/index.mjs' },
    ...extra,
})

describe('plugin discovery', () => {
    it('applies prefixes, keywords, blacklists and built-in-only packages', () => {
        const found = selectThirdPartyPlugins([
            pkg('tabby-docker'),
            pkg('tabby-quick-cmds', {}, ['tabby2-plugin']), // this fork's keyword
            pkg('not-a-plugin'),
            pkg('tabby-no-keyword', {}, ['other']),
            pkg('tabby-clickable-links'), // PLUGIN_BLACKLIST
            pkg('tabby-ssh'), // built in
            pkg('tabby-sidebar'), // built in
            pkg('tabby-better-sidebar'), // its old npm name, PLUGIN_BLACKLIST
            pkg('tabby-web'), // never loaded
            pkg('terminus-docker', {}, ['terminus-plugin']), // legacy copy, overridden
            pkg('tabby-hidden'),
        ], ['hidden'])
        expect(found.map(x => x.packageName)).toEqual(['tabby-docker', 'tabby-quick-cmds'])
        expect(found[0]).toMatchObject({ name: 'docker', isBuiltin: false, isLegacy: false, version: '1.0.0' })
    })

    it('keeps a legacy terminus-* plugin when there is no tabby-* one', () => {
        const found = selectThirdPartyPlugins([pkg('terminus-sync', {}, ['terminus-plugin'])])
        expect(found).toMatchObject([{ name: 'sync', isLegacy: true }])
    })

    it('takes the npm name from packageName, as plugins_list_installed returns PluginInfo', () => {
        const found = selectThirdPartyPlugins([
            pkg('docker', { packageName: 'tabby-docker' }),
            pkg('ssh', { packageName: 'tabby-ssh' }),
        ])
        expect(found).toMatchObject([{ name: 'docker', packageName: 'tabby-docker' }])
    })

    it('finds the ESM entry and builds tabby-plugin:// URLs', () => {
        expect(pluginEntry({ tabby: { entry: './dist/plugin.js' }, main: 'index.js' })).toBe('dist/plugin.js')
        expect(pluginEntry({ exports: { '.': { import: './dist/index.mjs', require: './dist/index.cjs' } } })).toBe('dist/index.mjs')
        expect(pluginEntry({ module: 'esm/index.js', main: 'cjs/index.js' })).toBe('esm/index.js')
        expect(pluginEntry({})).toBe('index.js')
        expect(pluginFileUrl('tabby-docker', 'dist/index.mjs', 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('tabby-plugin://tabby-docker/dist/index.mjs')
        expect(pluginFileUrl('@scope/tabby-x', 'a b.js', 'Mozilla/5.0 (Windows NT 10.0)')).toBe('http://tabby-plugin.localhost/@scope/tabby-x/a%20b.js')
    })

    it('rejects plugins pinned to another solid-js', () => {
        const host = { 'solid-js': '2.0.5' }
        expect(checkSharedVersions({ peerDependencies: { 'solid-js': '^2.0.0' } }, host)).toBeNull()
        expect(checkSharedVersions({ peerDependencies: { rxjs: '^7' } }, host)).toBeNull()
        expect(checkSharedVersions({}, host)).toBeNull()
        expect(checkSharedVersions({ peerDependencies: { 'solid-js': '^1.8.0' } }, host)).toMatch(/requires solid-js@\^1\.8\.0/)
        expect(checkSharedVersions({ dependencies: { 'solid-js': '2.1.0' } }, host)).toMatch(/2\.1\.0/)
    })
})

describe('import map', () => {
    it('re-exports every binding of a shared module, default included', async () => {
        const namespace = { createThing: () => 42, VALUE: 'v', default: 'dflt', 'not-an-identifier': 1, __esModule: true }
        const source = shimModuleSource('demo', namespace)
        expect(source).toContain(`globalThis["${SHARED_GLOBAL}"]["demo"]`)
        expect(source).not.toContain('__esModule')

        registerSharedModule('demo', namespace)
        const mod = await import(/* @vite-ignore */ `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`)
        expect(mod.createThing()).toBe(42)
        expect(mod.VALUE).toBe('v')
        expect(mod.default).toBe('dflt')
        expect(mod['not-an-identifier']).toBe(1)
    })

    it('maps registered modules (and terminus-* aliases) to shim URLs', () => {
        const map = buildImportMap({ 'solid-js': { a: 1 }, 'tabby-core': { b: 2 } }, source => `blob:${source.length}`)
        expect(Object.keys(map.imports).sort()).toEqual(['solid-js', 'tabby-core', 'terminus-core'])
        expect(map.imports['terminus-core']).toBe(map.imports['tabby-core'])
    })
})

describe('plugin loader', () => {
    const info = (name: string, info: any = {}) => selectThirdPartyPlugins([pkg(name, { info: { keywords: ['tabby-plugin'], ...info } })])[0]

    it('imports definePlugin() modules through the import map and reports failures', async () => {
        const good = definePlugin({ id: 'tabby-good' })
        const importer: ModuleImporter = {
            addImportMap: vi.fn(),
            import: vi.fn(async (url: string) => {
                if (url.includes('tabby-good')) {
                    return { default: good }
                }
                if (url.includes('tabby-angular')) {
                    return { default: class SomeNgModule {} }
                }
                throw new Error('404')
            }),
        }
        const progress = vi.fn()
        const result = await loadThirdPartyPlugins(
            [info('tabby-good', { module: 'esm.js' }), info('tabby-angular'), info('tabby-missing'), info('tabby-old', { peerDependencies: { 'solid-js': '^1' } })],
            { hostVersions: { 'solid-js': '2.0.5' }, importer, importMap: { imports: {} }, onProgress: progress },
        )
        expect(result.plugins).toEqual([good])
        expect(result.failures.map(f => f.plugin.packageName).sort()).toEqual(['tabby-angular', 'tabby-missing', 'tabby-old'])
        expect(String(result.failures.find(f => f.plugin.packageName === 'tabby-angular')!.error)).toMatch(/definePlugin/)
        expect(importer.addImportMap).toHaveBeenCalledOnce()
        expect(importer.import).toHaveBeenCalledWith('tabby-plugin://tabby-good/esm.js')
        expect(importer.import).toHaveBeenCalledTimes(3)
        expect(progress).toHaveBeenLastCalledWith(3, 3)
    })
})

describe('boot', () => {
    @Injectable({ providedIn: 'root' })
    class Greeting {
        text = 'hello from a plugin'
    }

    function backend (config = '', installed: InstalledPlugin[] = []): BootBackend {
        return { config: { read: async () => config }, plugins: { listInstalled: async () => installed } }
    }

    function mountInto () {
        const root = document.createElement('div')
        document.body.append(root)
        return (injector: any) => {
            const dispose = render(() => <AppShell injector={injector} fallback={() => <p>dev shell</p>} />, root)
            flush()
            return dispose
        }
    }

    it('bootstraps built-in and third-party plugins and renders ROOT_COMPONENT', async () => {
        const Root = () => <p class='root'>{useService(Greeting).text}</p>
        const thirdParty = definePlugin({ id: 'tabby-ui', providers: [{ provide: ROOT_COMPONENT, useValue: Root }] })
        const builtin = definePlugin({ id: 'tabby-core-test' })
        const loadPlugins = vi.fn(async (_plugins: { packageName: string }[]) => ({ plugins: [thirdParty], failures: [] }))
        const result = await boot({
            backend: backend('pluginBlacklist: [blocked]\nlanguage: de-DE\n', [pkg('tabby-ui'), pkg('tabby-blocked')]),
            builtins: [builtin],
            hostVersions: {},
            loadPlugins,
            mount: mountInto(),
        })
        expect(loadPlugins.mock.calls[0]![0].map(x => x.packageName)).toEqual(['tabby-ui'])
        expect(result.safeMode).toBe(false)
        expect(result.plugins.map((x: PluginDefinition) => x.id)).toEqual(['tabby-core-test', 'tabby-ui'])
        expect(document.querySelector('.root')!.textContent).toBe('hello from a plugin')
        const data = result.injector.get<BootstrapData>(BOOTSTRAP_DATA)
        expect(data.config.language).toBe('de-DE')
        expect(data.installedPlugins.map(x => [x.packageName, x.isBuiltin])).toEqual([['tabby-core-test', true], ['tabby-ui', false]])
        result.dispose()
        expect(result.injector.isDestroyed).toBe(true)
    })

    it('gives built-in plugins the version and author of the app, whatever pluginBlacklist says', async () => {
        const result = await boot({
            backend: backend('pluginBlacklist: [core-test]\n'),
            builtins: [definePlugin({ id: 'tabby-core-test', version: '0.0.1' })],
            hostVersions: {},
            mount: mountInto(),
        })
        expect(result.plugins.map(x => x.id)).toEqual(['tabby-core-test'])
        const [core] = result.data.installedPlugins
        expect(core).toMatchObject({ isBuiltin: true, version: __TABBY_VERSION__, author: __TABBY_AUTHOR__ })
        expect(core!.version).toMatch(/^\d+\.\d+\.\d+/)
        expect(core!.author).toBe('Tabby Developers')
        result.dispose()
    })

    it('falls back to safe mode when a third-party plugin breaks the bootstrap', async () => {
        const broken = definePlugin({ id: 'tabby-broken', bootstrap: () => { throw new Error('boom') } })
        const result = await boot({
            backend: backend('', [pkg('tabby-broken')]),
            builtins: [definePlugin({ id: 'tabby-core-test' })],
            hostVersions: {},
            loadPlugins: async () => ({ plugins: [broken], failures: [] }),
            mount: mountInto(),
        })
        expect(result.safeMode).toBe(true)
        expect(String(result.data.safeModeReason)).toMatch(/tabby-broken.*boom/)
        expect((globalThis as any).safeModeReason).toBe(result.data.safeModeReason)
        expect(result.plugins.map(x => x.id)).toEqual(['tabby-core-test'])
        expect(document.body.textContent).toContain('dev shell')
    })

    it('does not hide failures of the built-in plugins', async () => {
        await expect(boot({
            backend: backend(),
            builtins: [definePlugin({ id: 'tabby-core-test', bootstrap: () => { throw new Error('core broken') } })],
            hostVersions: {},
            mount: mountInto(),
        })).rejects.toThrow(/core broken/)
    })

    it('survives a malformed config file', () => {
        vi.spyOn(console, 'error').mockImplementation(() => null)
        expect(parseConfig('a: [unclosed')).toEqual({})
        expect(parseConfig('')).toEqual({})
        expect(parseConfig('42')).toEqual({})
    })
})

describe('locale', () => {
    it('bundles every locale/*.json and picks the language like LocaleService', async () => {
        expect(AVAILABLE_LOCALES).toContain('de-DE')
        expect(AVAILABLE_LOCALES).toContain('en-US')
        expect((await jsonLoader('de-DE'))['Abort all']).toBe('Alles abbrechen')
        expect(await jsonLoader('xx-XX')).toEqual({})
        expect(pickLanguage('fr-FR', ['de-DE'])).toBe('fr-FR')
        expect(pickLanguage(null, ['xx', 'de-DE', 'fr-FR'])).toBe('de-DE')
        expect(pickLanguage(undefined, ['xx'])).toBe('en-US')
    })
})
