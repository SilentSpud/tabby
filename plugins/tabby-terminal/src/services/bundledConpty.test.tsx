import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import {
    Backend, ConfigService, ConptyAPI, ConptyStatus, HostAppService, Injector, NotificationsService, Platform, PlatformService, bootstrapPlugins,
} from 'tabby-core'
import { BOOTSTRAP_DATA } from '../../../../frontend/src/boot/boot'
import { builtinPlugins } from '../../../../frontend/src/builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from '../../../../frontend/src/platform/browser'
import { hostInfo, setHostInfo } from '../../../tabby-core/src/hostInfo'
import { Mounted, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { TerminalSettingsTab } from '../components/terminalSettingsTab.component'
import { BundledConptyService } from './bundledConpty.service'

vi.mock('../../../tabby-core/src/ui/monaco', () => import('../../../tabby-core/src/ui/monaco.fake'))

const STATUS: ConptyStatus = {
    supported: true,
    installed: false,
    version: '1.25.261109001',
    path: null,
    previous: false,
    downloadSize: 1763943,
    source: 'https://api.nuget.org/x.nupkg',
}

function fakeConpty (status: Partial<ConptyStatus> = {}) {
    const state = { ...STATUS, ...status }
    let failInstall: Error|null = null
    let finishInstall: (() => void)|null = null
    const api = {
        status: vi.fn(async () => ({ ...state })),
        install: vi.fn(async (onProgress?: (p: { received: number, total: number }) => void) => {
            onProgress?.({ received: 882000, total: state.downloadSize })
            if (failInstall) {
                throw failInstall
            }
            await new Promise<void>(resolve => { finishInstall = resolve })
            state.installed = true
            state.path = 'C:\\Users\\me\\AppData\\Local\\com.silentspud.tabby\\conpty\\1.25.261109001\\x64'
            return { ...state }
        }),
        remove: vi.fn(async () => {
            state.installed = false
            return { pendingRestart: true }
        }),
    } satisfies ConptyAPI
    return {
        api,
        failWith: (e: Error) => { failInstall = e },
        finish: () => finishInstall?.(),
    }
}

async function boot (): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\n')
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{ provide: BOOTSTRAP_DATA, useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' } }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    injector.get(ConfigService).store.terminal.useConPTY = false
    return injector
}

/** The booted app as the Windows desktop app: a Windows host and a backend that has `conpty` */
function windowsInjector (root: Injector, conpty: ConptyAPI): Injector {
    const override = <T extends object>(base: T, props: Record<string, unknown>): T =>
        Object.create(base, Object.fromEntries(Object.entries(props).map(([k, value]) => [k, { value }])))
    return Injector.create({
        parent: root,
        providers: [
            { provide: HostAppService, useValue: override(root.get(HostAppService), { platform: Platform.Windows }) },
            { provide: Backend, useValue: override(root.get(Backend), { conpty }) },
            { provide: BundledConptyService, useClass: BundledConptyService },
        ],
    })
}

const savedHostInfo = { ...hostInfo }
let mounted: Mounted|null = null
beforeEach(() => {
    localStorage.clear()
    setHostInfo({ platform: 'win32', release: '10.0.26200' })
})
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
    setHostInfo(savedHostInfo)
})

describe('BundledConptyService', () => {
    it('downloads only after the user agrees, then turns the setting on', async () => {
        const root = await boot()
        const config = root.get(ConfigService)
        const fake = fakeConpty()
        const injector = windowsInjector(root, fake.api)
        const ask = vi.spyOn(root.get(PlatformService), 'showMessageBox').mockResolvedValueOnce({ response: 1 })
        const service = injector.get(BundledConptyService)
        expect(service.available).toBe(true)

        expect(await service.enable()).toBe(false)
        expect(ask.mock.calls[0][0].detail).toContain('1.7 MB from nuget.org')
        expect(ask.mock.calls[0][0].detail).toContain('your user profile')
        expect(fake.api.install).not.toHaveBeenCalled()
        expect(config.store.terminal.useConPTY).toBe(false)

        ask.mockResolvedValueOnce({ response: 0 })
        const progress = vi.fn()
        const enabled = service.enable(progress)
        await vi.waitFor(() => expect(fake.api.install).toHaveBeenCalled())
        expect(progress).toHaveBeenCalledWith({ received: 882000, total: 1763943 })
        expect(config.store.terminal.useConPTY).toBe(false)
        fake.finish()
        expect(await enabled).toBe(true)
        expect(config.store.terminal.useConPTY).toBe(true)

        // Installed: no second prompt or download.
        expect(await service.enable()).toBe(true)
        expect(ask).toHaveBeenCalledTimes(2)
        expect(fake.api.install).toHaveBeenCalledTimes(1)
    })

    it('unticks the setting and shows the error when the download fails', async () => {
        const root = await boot()
        const config = root.get(ConfigService)
        const fake = fakeConpty()
        fake.failWith(new Error('the downloaded ConPTY package does not match its pinned SHA-256'))
        vi.spyOn(root.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        const error = vi.spyOn(root.get(NotificationsService), 'error')
        config.store.terminal.useConPTY = true
        expect(await windowsInjector(root, fake.api).get(BundledConptyService).enable()).toBe(false)
        expect(config.store.terminal.useConPTY).toBe(false)
        expect(error).toHaveBeenCalledWith('Could not download the newer ConPTY', expect.stringContaining('pinned SHA-256'))
    })

    it('stays off when turned off while the download runs', async () => {
        const root = await boot()
        const config = root.get(ConfigService)
        const fake = fakeConpty()
        const ask = vi.spyOn(root.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        const service = windowsInjector(root, fake.api).get(BundledConptyService)

        const enabled = service.enable()
        await vi.waitFor(() => expect(fake.api.install).toHaveBeenCalled())
        await service.disable()
        fake.finish()
        expect(await enabled).toBe(false)
        expect(config.store.terminal.useConPTY).toBe(false)
        expect(ask).toHaveBeenCalledTimes(1)

        // A later enable is not affected by the earlier cancel.
        expect(await service.enable()).toBe(true)
        expect(config.store.terminal.useConPTY).toBe(true)
    })

    it('turning it off offers to delete the files', async () => {
        const root = await boot()
        const config = root.get(ConfigService)
        const fake = fakeConpty({ installed: true })
        config.store.terminal.useConPTY = true
        const ask = vi.spyOn(root.get(PlatformService), 'showMessageBox').mockResolvedValueOnce({ response: 1 })
        const service = windowsInjector(root, fake.api).get(BundledConptyService)

        await service.disable()
        expect(config.store.terminal.useConPTY).toBe(false)
        expect(ask.mock.calls[0][0].buttons).toEqual(['Delete', 'Keep'])
        expect(fake.api.remove).not.toHaveBeenCalled()

        const info = vi.spyOn(root.get(NotificationsService), 'info')
        ask.mockResolvedValueOnce({ response: 0 })
        await service.disable()
        expect(fake.api.remove).toHaveBeenCalledTimes(1)
        expect(info).toHaveBeenCalledWith(expect.stringContaining('next time Tabby starts'))

        // Nothing installed: no question.
        await service.disable()
        expect(ask).toHaveBeenCalledTimes(2)
    })

    it('fetches a newly pinned version at startup only after an earlier download', async () => {
        const root = await boot()
        const config = root.get(ConfigService)
        const fake = fakeConpty({ previous: true })
        const service = windowsInjector(root, fake.api).get(BundledConptyService)

        await service.ensureCurrent()
        expect(fake.api.status).toHaveBeenCalledTimes(1)
        expect(fake.api.install).not.toHaveBeenCalled()

        // On, but never downloaded: no download without consent, and the setting goes off.
        const fresh = fakeConpty()
        config.store.terminal.useConPTY = true
        await windowsInjector(root, fresh.api).get(BundledConptyService).ensureCurrent()
        expect(fresh.api.install).not.toHaveBeenCalled()
        expect(config.store.terminal.useConPTY).toBe(false)

        config.store.terminal.useConPTY = true
        const update = service.ensureCurrent()
        expect(service.ensureCurrent()).toBe(update)
        await vi.waitFor(() => expect(fake.api.install).toHaveBeenCalled())
        fake.finish()
        await update
        expect(fake.api.install).toHaveBeenCalledTimes(1)
    })
})

describe('TerminalSettingsTab', () => {
    it('shows download progress while the toggle turns on and unticks it on failure', async () => {
        const root = await boot()
        const config = root.get(ConfigService)
        const fake = fakeConpty()
        vi.spyOn(root.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        mounted = mount(() => <TerminalSettingsTab />, [], windowsInjector(root, fake.api))
        await settle(10)

        const toggle = () => {
            const title = [...document.querySelectorAll('*')].find(el => !el.children.length && el.textContent === 'Use the downloaded ConPTY')!
            let line = title.parentElement!
            while (!line.querySelector('input[type=checkbox]')) {
                line = line.parentElement!
            }
            return line.querySelector<HTMLInputElement>('input[type=checkbox]')!
        }
        expect(toggle().checked).toBe(false)
        toggle().click()
        await settle(10)
        expect(document.querySelector('[role=status]')?.textContent).toBe('Downloading ConPTY: 50%')
        // Can't be turned off mid-download
        expect(toggle().checked).toBe(true)
        expect(toggle().disabled).toBe(true)
        toggle().click()
        await settle(10)
        expect(fake.api.remove).not.toHaveBeenCalled()
        fake.finish()
        await settle(10)
        expect(document.querySelector('[role=status]')).toBeNull()
        expect(config.store.terminal.useConPTY).toBe(true)
        expect(toggle().disabled).toBe(false)

        toggle().click()
        await settle(10)
        expect(config.store.terminal.useConPTY).toBe(false)
        expect(fake.api.remove).toHaveBeenCalledTimes(1)

        fake.failWith(new Error('network down'))
        toggle().click()
        await settle(10)
        expect(config.store.terminal.useConPTY).toBe(false)
        expect(toggle().checked).toBe(false)
    })
    it('shows the toggle off and disabled, with the reason, before build 19041', async () => {
        setHostInfo({ platform: 'win32', release: '10.0.18363' })
        const root = await boot()
        const config = root.get(ConfigService)
        config.store.terminal.useConPTY = true
        const fake = fakeConpty()
        const ask = vi.spyOn(root.get(PlatformService), 'showMessageBox')
        mounted = mount(() => <TerminalSettingsTab />, [], windowsInjector(root, fake.api))
        await settle(10)

        const input = [...document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
            .find(i => i.closest('.form-line')?.textContent?.includes('Use the downloaded ConPTY'))!
        expect(input.closest('.form-line')?.textContent).toContain('Windows 10 2004 (build 19041) or above is required for the downloaded ConPTY')
        expect(input.checked).toBe(false)
        expect(input.disabled).toBe(true)
        input.click()
        await settle(10)
        expect(ask).not.toHaveBeenCalled()
        expect(fake.api.install).not.toHaveBeenCalled()
    })

    it('greys out the download when the pinned version is already downloaded', async () => {
        const root = await boot()
        const fake = fakeConpty()
        vi.spyOn(root.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        mounted = mount(() => <TerminalSettingsTab />, [], windowsInjector(root, fake.api))
        await settle(10)

        const button = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Download' || b.textContent === 'Up to date')!
        expect(button().textContent).toBe('Download')
        expect(button().disabled).toBe(false)
        button().click()
        await settle(10)
        expect(button().disabled).toBe(true)
        fake.finish()
        await settle(10)

        expect(button().textContent).toBe('Up to date')
        expect(button().disabled).toBe(true)
        expect(document.body.textContent).toContain('ConPTY 1.25.261109001 is already downloaded')
    })
})
