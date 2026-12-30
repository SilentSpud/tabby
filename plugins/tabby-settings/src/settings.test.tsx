import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { Subject, lastValueFrom } from 'rxjs'
import * as yaml from 'js-yaml'
import {
    AppService, AppShell, Backend, ConfigService, HostAppService, Injectable, Injector, Platform, InjectorProvider, ModalService, NotificationsService, PlatformService, ProfileProvider, ProfilesService, SETTINGS_TAB, UnlockVaultModal, VaultService,
    bootstrapPlugins, serializeConfig, type PartialProfile, type Profile, type ProfileSettingsProps,
} from 'tabby-core'
import { BOOTSTRAP_DATA, type BootstrapData } from '../../../frontend/src/boot/boot'
import { builtinPlugins } from '../../../frontend/src/builtins'
import { BrowserHostAppService, CONFIG_STORAGE_KEY, browserBackend, browserPlatformPlugin } from '../../../frontend/src/platform/browser'
import { SettingsTabComponent } from './components/settingsTab.component'
import { EditProfileModal } from './components/editProfileModal.component'
import { getValidParents } from './components/editProfileGroupModal.component'
import { readHotkeys, writeHotkeys } from './components/hotkeySettingsTab.component'
import { sanitizeHtml } from './sanitize'
import { SettingsCommandProvider } from './commands'
import { ConfigSyncService, isAllowedSyncHost, syncTokenAccount } from './services/configSync.service'
import { FakeWebDAVServer } from './services/webdavServer.fake'
import { ConfigSyncPartProvider } from './api'
import { applyChanges, type Change } from './syncDiff'
import { ConfigSyncSettingsTab } from './components/configSyncSettingsTab.component'
import { LinkConfirmationSettings } from './components/linkConfirmationSettings.component'
import { importElectronConfig } from './components/electronImportModal.component'
import { SetVaultPassphraseModal } from './components/setVaultPassphraseModal.component'
import { VaultSettingsTab } from './components/vaultSettingsTab.component'

vi.mock('../../tabby-core/src/ui/monaco', () => import('../../tabby-core/src/ui/monaco.fake'))

@Injectable()
class LinuxHostApp extends BrowserHostAppService {
    get platform (): Platform { return Platform.Linux }
}

function bootstrapData (): BootstrapData {
    return { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' }
}

async function boot (configYaml = 'enableWelcomeTab: false\n', providers: any[] = []): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, configYaml)
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{ provide: BOOTSTRAP_DATA, useValue: bootstrapData() }, ...providers],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    return injector
}

async function until<T> (fn: () => T|null|undefined|false, what = 'condition'): Promise<T> {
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

function pressCtrlS (target: HTMLElement): void {
    for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(new KeyboardEvent(type, { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }))
    }
}

function mountApp (injector: Injector): { root: HTMLElement, dispose: () => void } {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AppShell injector={injector} />, root)
    return { root, dispose }
}

function storedConfig (): any {
    return yaml.load(localStorage.getItem(CONFIG_STORAGE_KEY) ?? '')
}

beforeEach(() => localStorage.clear())
afterEach(() => { document.body.innerHTML = '' })

describe('tabby-settings plugin', () => {
    it('provides SETTINGS_TAB and opens the settings tab with its pages', async () => {
        const injector = await boot()
        expect(injector.get(SETTINGS_TAB)).toBe(SettingsTabComponent)
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open()
        const tab = await until(() => root.querySelector('settings-tab .settings-tab'), 'settings tab')
        const links = Array.from(tab.querySelectorAll('[role=tab]')).map(x => x.textContent?.trim())
        expect(links).toEqual(expect.arrayContaining(['Application', 'Profiles & connections', 'Hotkeys', 'Window', 'Tabs', 'Vault', 'Config sync', 'Plugins', 'Config file']))
        expect(tab.querySelector('h3')?.textContent).toBe('Application settings')

        // a second open() reuses the tab and switches the page
        injector.get(SettingsCommandProvider).open('window')
        await until(() => root.querySelector('settings-tab h3')?.textContent === 'Window', 'window page')
        expect(injector.get(AppService).tabs.length).toBe(1)
        dispose()
        injector.destroy()
    })

    it('persists a toggled setting to the config file and shows the restart prompt', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open('tabs')
        await until(() => root.querySelector('settings-tab h3')?.textContent === 'Tabs', 'tabs page')

        const line = Array.from(root.querySelectorAll('settings-tab .form-line'))
            .find(x => x.querySelector('.title')?.textContent === 'Close the window after closing the last tab')!
        const toggle = line.querySelector<HTMLInputElement>('input[type=checkbox]')!
        expect(toggle.checked).toBe(false)
        toggle.click()
        await until(() => storedConfig()?.appearance?.lastTabClosesWindow === true, 'saved config')
        expect(config.store.appearance.lastTabClosesWindow).toBe(true)

        // radio group: tabs location
        const tabsLine = Array.from(root.querySelectorAll('settings-tab .form-line')).find(x => x.querySelector('.title')?.textContent === 'Tabs location')!
        const bottom = Array.from(tabsLine.querySelectorAll<HTMLButtonElement>('button')).find(x => x.textContent === 'Bottom')!
        expect(bottom.getAttribute('aria-pressed')).toBe('false')
        bottom.click()
        await until(() => storedConfig()?.appearance?.tabsLocation === 'bottom', 'tabs location saved (debounced)')

        injector.get(SettingsCommandProvider).open('window')
        await until(() => root.querySelector('settings-tab h3')?.textContent === 'Window', 'window page')
        // Tabby Web has its own beforeunload prompt instead
        expect(Array.from(root.querySelectorAll('settings-tab .title')).some(x => x.textContent === 'Ask before closing the window')).toBe(false)

        expect(root.querySelector('.restart-button')).toBeNull()
        config.requestRestart()
        await until(() => root.querySelector('.restart-button'), 'restart prompt')
        dispose()
        injector.destroy()
    })

    it('offers the window close confirmation on the desktop app, off by default', async () => {
        const injector = await boot(undefined, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const config = injector.get(ConfigService)
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open('window')
        await until(() => root.querySelector('settings-tab h3')?.textContent === 'Window', 'window page')

        const line = Array.from(root.querySelectorAll('settings-tab .form-line'))
            .find(x => x.querySelector('.title')?.textContent === 'Ask before closing the window')!
        const toggle = line.querySelector<HTMLInputElement>('input[type=checkbox]')!
        expect(toggle.checked).toBe(false)
        toggle.click()
        await until(() => storedConfig()?.confirmClose === true, 'saved config')
        expect(config.store.confirmClose).toBe(true)
        dispose()
        injector.destroy()
    })

    it('collapses a profile group and remembers it', async () => {
        const injector = await boot()
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open('profiles')
        const row = await until(() => root.querySelector<HTMLElement>('settings-tab [data-group-id]'), 'group row')
        const id = row.getAttribute('data-group-id')!
        const item = row.closest('[role=treeitem]')!
        expect(item.getAttribute('aria-expanded')).toBe('true')
        row.click()
        await until(() => item.getAttribute('aria-expanded') === 'false', 'collapsed')
        expect(JSON.parse(localStorage.getItem('profileGroupCollapsed')!)[id]).toBe(true)
        dispose()
        injector.destroy()
    })

    it('records a hotkey through the hotkey input modal', async () => {
        const injector = await boot()
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open('hotkeys')
        const row = await until(() => root.querySelector('[data-hotkey-id="settings"]'), 'settings hotkey row')
        expect([...row.querySelectorAll('.stroke kbd')].map(x => x.textContent)).toEqual(['Ctrl', ','])
        ;(row.querySelector('.add') as HTMLElement).click()
        await until(() => document.querySelector('hotkey-input-modal'), 'hotkey modal')
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true }))
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true }))
        const stroke = await until(() => document.querySelector('[data-testid="hotkey-strokes"] .stroke'), 'recorded stroke')
        expect([...stroke.querySelectorAll('kbd')].map(x => x.textContent)).toEqual(['Ctrl', 'K'])
        await new Promise(resolve => setTimeout(resolve, 1200))
        await until(() => !document.querySelector('hotkey-input-modal'), 'modal closed')
        const saved = await until(() => storedConfig()?.hotkeys?.settings, 'saved hotkeys')
        expect(saved).toHaveLength(2)
        expect(saved[1]).toMatch(/Ctrl-K/i)
        dispose()
        injector.destroy()
    })

    it('edits the raw config file after confirming the diff', async () => {
        const injector = await boot('enableWelcomeTab: false\nlanguage: de-DE\n')
        const config = injector.get(ConfigService)
        const notice = vi.spyOn(injector.get(NotificationsService), 'notice')
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open('config-file')
        const editor = await until(() => root.querySelector<HTMLTextAreaElement>('[data-testid="config-file"] textarea'), 'editor')
        expect(editor.value).toContain('language: de-DE')
        expect(editor.dataset.language).toBe('yaml')
        const saveButton = () => root.querySelector<HTMLButtonElement>('[data-testid="save-config-file"]')

        // Nothing to save: greyed out, and both the click and Ctrl+S say why
        expect(saveButton()!.disabled).toBe(true)
        root.querySelector<HTMLElement>('[data-testid="save-config-file-wrapper"]')!.click()
        pressCtrlS(editor)
        expect(notice).toHaveBeenCalledTimes(2)
        expect(notice).toHaveBeenLastCalledWith('There are no changes to save')

        editor.value = editor.value.replace('de-DE', 'fr-FR')
        editor.dispatchEvent(new InputEvent('input', { bubbles: true }))
        flush()
        expect(saveButton()!.disabled).toBe(false)

        // Cancel leaves the file alone
        saveButton()!.click()
        const diff = await until(() => document.querySelector<HTMLElement>('[data-testid="diff-confirm-editor"] .fake-diff-editor'), 'diff')
        expect(diff.dataset.original).toContain('language: de-DE')
        expect(diff.dataset.modified).toContain('language: fr-FR')
        document.querySelector<HTMLButtonElement>('[data-testid="diff-cancel"]')!.click()
        await until(() => !document.querySelector('[data-testid="diff-confirm-editor"]'), 'diff closed')
        expect(config.store.language).toBe('de-DE')
        await until(() => saveButton()?.disabled === false, 'save enabled again')

        pressCtrlS(editor)
        await until(() => document.querySelector('[data-testid="diff-confirm"]'), 'diff again')
        document.querySelector<HTMLButtonElement>('[data-testid="diff-confirm"]')!.click()
        await until(() => config.store.language === 'fr-FR', 'config reloaded')
        expect(storedConfig().language).toBe('fr-FR')
        await until(() => saveButton()?.disabled, 'saved state')
        expect(notice).toHaveBeenCalledTimes(2)

        editor.value = 'a: [b'
        editor.dispatchEvent(new InputEvent('input', { bubbles: true }))
        flush()
        expect(saveButton()).toBeNull()
        dispose()
        injector.destroy()
    })
})

describe('config file editor and the vault', () => {
    const seal = (v: unknown) => ({ sealed: JSON.stringify(v) }) as any
    const open = (stored: any) => JSON.parse(stored.sealed)
    const secret = (host: string) => ({ type: 'ssh:password', key: { host }, value: host })
    const sealed = (...names: string[]) => seal({ config: {}, secrets: names.map(secret) })
    const hosts = (stored: any) => open(stored).secrets.map((s: any) => s.key.host).sort()

    /** The editor open on a config whose pretend vault holds `a` */
    async function openEditor (encrypted: boolean) {
        const injector = await boot('enableWelcomeTab: false\nlanguage: de-DE\n')
        const vault = injector.get(VaultService)
        const config = injector.get(ConfigService)
        vault.encrypt = async v => seal(v)
        vault.decrypt = async stored => open(stored)
        vault.load = async () => vault.store ? open(vault.store) : null
        ;(vault as any).unlock = async () => null
        vault.store = sealed('a')
        config.store.vault = vault.store
        config.store.encrypted = encrypted
        await config.save()
        const { root, dispose } = mountApp(injector)
        injector.get(SettingsCommandProvider).open('config-file')
        const editor = await until(() => root.querySelector<HTMLTextAreaElement>('[data-testid="config-file"] textarea'), 'editor')
        const edit = (change: (doc: any) => void) => {
            const doc = yaml.load(editor.value)
            change(doc)
            editor.value = yaml.dump(doc)
            editor.dispatchEvent(new InputEvent('input', { bubbles: true }))
            flush()
        }
        const write = vi.spyOn(config, 'writeRaw')
        const save = async () => {
            const calls = write.mock.calls.length
            const button = () => root.querySelector<HTMLButtonElement>('[data-testid="save-config-file"]')
            await until(() => button()?.disabled === false, 'the save button')
            button()!.click()
            await until(() => document.querySelector('[data-testid="diff-confirm"]'), 'the diff')
            document.querySelector<HTMLButtonElement>('[data-testid="diff-confirm"]')!.click()
            await until(() => write.mock.calls.length > calls, 'the write')
            await write.mock.results[calls].value
            await until(() => button()?.disabled, 'the saved state')
        }
        return { injector, vault, config, editor, edit, save, done: () => { dispose(); injector.destroy() } }
    }

    it.each([['plaintext', false], ['encrypted', true]])('keeps secrets saved since the text of the %s config was loaded', async (_name, encrypted) => {
        const { vault, config, editor, edit, save, done } = await openEditor(encrypted)
        edit(doc => { doc.language = 'fr-FR' })
        await vault.addSecret(secret('b'))
        await config.save()
        expect(hosts((yaml.load(editor.value) as any).vault)).toEqual(['a'])
        await save()
        expect(config.store.language).toBe('fr-FR')
        expect(hosts(vault.store)).toEqual(['a', 'b'])
        expect(hosts(storedConfig().vault)).toEqual(['a', 'b'])
        await until(() => hosts((yaml.load(editor.value) as any).vault).length === 2, 'the current vault in the editor')

        edit(doc => { doc.language = 'it-IT' })
        await vault.addSecret(secret('c'))
        await config.save()
        await save()
        expect(config.store.language).toBe('it-IT')
        expect(hosts(vault.store)).toEqual(['a', 'b', 'c'])
        expect(hosts(storedConfig().vault)).toEqual(['a', 'b', 'c'])
        done()
    })

    it('keeps a secret saved while the text is being written', async () => {
        const { injector, vault, config, edit, save, done } = await openEditor(false)
        const platform = injector.get(PlatformService)
        const write = platform.saveConfig.bind(platform)
        let added: Promise<void>|undefined
        platform.saveConfig = async content => {
            if (content.includes('fr-FR')) {
                added ??= vault.addSecret(secret('b'))
            }
            await write(content)
            // A real disk leaves time for more
            await new Promise(resolve => setTimeout(resolve, 20))
        }
        edit(doc => { doc.language = 'fr-FR' })
        await save()
        expect(added).toBeDefined()
        await added
        await config.save()
        expect(config.store.language).toBe('fr-FR')
        expect(hosts(vault.store)).toEqual(['a', 'b'])
        expect(hosts(storedConfig().vault)).toEqual(['a', 'b'])
        done()
    })

    it.each([['plaintext', false], ['encrypted', true]])('applies a vault edited in the text of the %s config', async (_name, encrypted) => {
        const { vault, config, edit, save, done } = await openEditor(encrypted)
        edit(doc => { doc.vault = sealed('mine') })
        await vault.addSecret(secret('b'))
        await config.save()
        await save()
        expect(hosts(vault.store)).toEqual(['mine'])
        expect(hosts(storedConfig().vault)).toEqual(['mine'])

        // The edit is in place now, so it is not applied again over later secrets
        edit(doc => { doc.language = 'fr-FR' })
        await vault.addSecret(secret('c'))
        await config.save()
        await save()
        expect(hosts(vault.store)).toEqual(['c', 'mine'])
        done()
    })

    it('removes and adds a vault with the text', async () => {
        const { vault, edit, save, done } = await openEditor(false)
        edit(doc => { delete doc.vault })
        await save()
        expect(vault.isEnabled()).toBe(false)
        expect(storedConfig().vault).toBeUndefined()
        edit(doc => { doc.vault = sealed('new') })
        await save()
        expect(hosts(vault.store)).toEqual(['new'])
        done()
    })

    it('does not write invalid YAML', async () => {
        const { injector, config, done } = await openEditor(false)
        const before = localStorage.getItem(CONFIG_STORAGE_KEY)
        const write = vi.spyOn(config, 'writeRaw')
        const tab = injector.get(AppService).tabs[0] as SettingsTabComponent
        await tab.saveConfigFile('a: [b', config.readRaw())
        expect(write).not.toHaveBeenCalled()
        expect(localStorage.getItem(CONFIG_STORAGE_KEY)).toBe(before)
        done()
    })
})

describe('tabby:// link settings', () => {
    it('shows the stored answers and changes them', async () => {
        const injector = await boot('enableWelcomeTab: false\nlinkConfirmations:\n  profile: deny\n')
        const config = injector.get(ConfigService)
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <InjectorProvider value={injector}><LinkConfirmationSettings /></InjectorProvider>, root)
        const select = (action: string) => root.querySelector<HTMLSelectElement>(`[data-testid=link-confirmation-${action}]`)!
        await until(() => select('profile'), 'settings rendered')
        expect(['open', 'profile', 'recent', 'quickConnect', 'run', 'paste'].map(x => select(x).value)).toEqual(['ask', 'deny', 'ask', 'ask', 'ask', 'ask'])

        // Turning the prompt back on
        select('profile').value = 'ask'
        select('profile').dispatchEvent(new Event('change', { bubbles: true }))
        await until(() => config.store.linkConfirmations.profile === 'ask', 'config changed')
        // The default isn't written to the file
        await until(() => storedConfig()?.linkConfirmations?.profile !== 'deny', 'saved config')

        // An answer stored from a prompt shows up
        config.store.linkConfirmations.open = 'allow'
        await until(() => select('open').value === 'allow', 'select updated')
        dispose()
        injector.destroy()
    })
})

describe('profile editor', () => {
    interface TestProfile extends Profile { options: { host: string, ports: number[] } }

    function TestSettings (props: ProfileSettingsProps<TestProfile>) {
        props.onSave(() => props.update(p => { p.options.ports.push(99) }))
        return <div class='test-settings'>
            <input class='host' value={props.profile.options.host} onInput={e => props.update(p => { p.options.host = e.currentTarget.value })} />
            <span class='ports'>{props.profile.options.ports.join(',')}</span>
            <button class='add-port' onClick={() => props.update(p => { p.options.ports.push(1) })}>add</button>
        </div>
    }

    class TestProvider extends ProfileProvider<TestProfile> {
        id = 'test'
        name = 'Test'
        settingsComponent = TestSettings
        configDefaults = { options: { host: 'default-host', ports: [] as number[] } }
        async getBuiltinProfiles () { return [] }
        async getNewTabParameters (): Promise<any> { return null }
        getDescription (p: PartialProfile<TestProfile>) { return p.options?.host ?? '' }
    }

    it('hosts the provider settings component with profile/update/onSave and saves the result', async () => {
        const injector = await boot('enableWelcomeTab: false\n', [{ provide: ProfileProvider, useClass: TestProvider, multi: true }])
        const { dispose } = mountApp(injector)
        const provider = injector.get(ProfilesService).getProviders().find(x => x.id === 'test')!
        const profile: PartialProfile<TestProfile> = { type: 'test', name: 'Mine', options: { ports: [] } }
        const ref = injector.get(ModalService).open<any, PartialProfile<TestProfile>>(EditProfileModal, { profile, profileProvider: provider })
        const slot = await until(() => document.querySelector('.profile-settings-slot .test-settings'), 'settings slot')
        // Unsaved, so titled by its type rather than its name
        expect(document.querySelector('.tabby-modal-title')?.textContent?.trim()).toBe('New Test profile')
        const host = slot.querySelector<HTMLInputElement>('.host')!
        expect(host.value).toBe('default-host')
        host.value = 'example.com'
        host.dispatchEvent(new InputEvent('input', { bubbles: true }))
        slot.querySelector<HTMLButtonElement>('.add-port')!.click()
        await until(() => slot.querySelector('.ports')?.textContent === '1', 'in-place update rendered')

        const name = document.querySelector<HTMLInputElement>('[data-testid="profile-name"]')!
        name.value = 'Renamed'
        name.dispatchEvent(new InputEvent('input', { bubbles: true }))
        flush()

        document.querySelector<HTMLButtonElement>('[data-testid="save-profile"]')!.click()
        const result = await ref.result
        expect(result.name).toBe('Renamed')
        expect(result.options).toEqual({ host: 'example.com', ports: [1, 99] })
        dispose()
        injector.destroy()
    })

    const byText = (text: string, selector = 'button') => [...document.querySelectorAll<HTMLElement>(selector)].find(x => x.textContent?.trim() === text)
    const escape = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    const pressOutside = () => {
        const backdrop = document.querySelector('.tabby-modal')!
        backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
        backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
    }
    function click (el: Element) {
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
    }

    async function openEditor (profile: PartialProfile<TestProfile>) {
        const injector = await boot('enableWelcomeTab: false\n', [{ provide: ProfileProvider, useClass: TestProvider, multi: true }])
        const { dispose } = mountApp(injector)
        const provider = injector.get(ProfilesService).getProviders().find(x => x.id === 'test')!
        const ref = injector.get(ModalService).open<any, PartialProfile<TestProfile>>(EditProfileModal, { profile, profileProvider: provider })
        const slot = await until(() => document.querySelector('.profile-settings-slot .test-settings'), 'settings slot')
        await new Promise(resolve => setTimeout(resolve, 20))
        return { ref, slot, done: () => { dispose(); injector.destroy() } }
    }

    it('closes on Escape and outside presses at once when nothing changed', async () => {
        const first = await openEditor({ type: 'test', name: 'Mine', options: { host: 'default-host', ports: [] } })
        escape()
        await expect(first.ref.result).rejects.toBeDefined()
        expect(byText('Discard', 'button')).toBeUndefined()
        first.done()

        const second = await openEditor({ type: 'test', name: 'Mine', options: { ports: [] } })
        pressOutside()
        await expect(second.ref.result).rejects.toBeDefined()
        second.done()
    })

    it('asks before Escape or an outside press throws away changes', async () => {
        const { ref, slot, done } = await openEditor({ type: 'test', name: 'Mine', options: { ports: [] } })
        slot.querySelector<HTMLButtonElement>('.add-port')!.click()
        await until(() => slot.querySelector('.ports')?.textContent === '1', 'in-place update rendered')

        escape()
        const keep = await until(() => byText('Keep editing'), 'discard confirmation')
        expect(byText('Discard the changes?', '*')).toBeInTheDocument()
        click(keep)
        await until(() => !byText('Keep editing'), 'confirmation closed')
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(ref.closed).toBe(false)

        pressOutside()
        click(await until(() => byText('Discard'), 'discard confirmation'))
        await expect(ref.result).rejects.toBeDefined()
        done()
    })

    it('counts a name set back to its first value as unchanged', async () => {
        const { ref, done } = await openEditor({ type: 'test', name: 'Mine', options: { ports: [] } })
        const name = document.querySelector<HTMLInputElement>('[data-testid="profile-name"]')!
        for (const value of ['Other', 'Mine']) {
            name.value = value
            name.dispatchEvent(new InputEvent('input', { bubbles: true }))
        }
        flush()
        escape()
        await expect(ref.result).rejects.toBeDefined()
        done()
    })
})

describe('helpers', () => {
    it('reads and writes nested hotkey ids', () => {
        const store: any = { hotkeys: { profile: {} } }
        writeHotkeys(store, 'profile.abc', [{ strokes: ['Ctrl-A'], isDuplicate: false }, { strokes: ['Ctrl-B', 'C'], isDuplicate: false }])
        expect(store.hotkeys.profile.abc).toEqual(['Ctrl-A', ['Ctrl-B', 'C']])
        expect(readHotkeys(store, 'profile.abc')).toEqual(['Ctrl-A', ['Ctrl-B', 'C']])
        expect(readHotkeys(store, 'missing.x')).toEqual([])
    })

    it('never offers a group or its descendants as its own parent', () => {
        const groups = [
            { id: 'a', name: 'A' }, { id: 'b', name: 'B', parentGroupId: 'a' },
            { id: 'c', name: 'C', parentGroupId: 'b' }, { id: 'd', name: 'D' },
        ]
        expect(getValidParents(groups, 'a').map(x => x.id)).toEqual(['d'])
        expect(getValidParents(groups, 'c').map(x => x.id)).toEqual(['a', 'b', 'd'])
    })

    it('sanitizes release notes HTML', () => {
        const html = sanitizeHtml('<p onclick="x()">Hi <a href="javascript:alert(1)">x</a><a href="https://e.com">y</a></p><script>bad()</script><img src="https://i/x.png" onerror="z()"><custom>text</custom>')
        expect(html).toBe('<p>Hi <a>x</a><a href="https://e.com">y</a></p><img src="https://i/x.png">text')
    })
})

describe('config sync', () => {
    // Every boot shares one browser backend: the token's keychain entry depends on these two
    const { keychain } = browserBackend
    const configApi = { ...browserBackend.config }
    afterEach(() => {
        browserBackend.keychain = keychain
        browserBackend.config = { ...configApi }
    })

    it('allows HTTPS, and plain HTTP only on loopback', () => {
        expect(isAllowedSyncHost('https://sync.example.com')).toBe(true)
        expect(isAllowedSyncHost('http://127.0.0.1:8080')).toBe(true)
        expect(isAllowedSyncHost('http://localhost')).toBe(true)
        expect(isAllowedSyncHost('http://[::1]:9')).toBe(true)
        expect(isAllowedSyncHost('http://sync.example.com')).toBe(false)
        expect(isAllowedSyncHost('http://127.0.0.1.evil.com')).toBe(false)
        expect(isAllowedSyncHost('http://localhost@evil.com')).toBe(false)
        expect(isAllowedSyncHost('ftp://localhost')).toBe(false)
    })

    it('talks to the sync API through Backend.http', async () => {
        const injector = await boot('enableWelcomeTab: false\nconfigSync:\n  host: https://sync.example/\n  token: t0k\n')
        const calls: any[] = []
        injector.get(Backend).http = {
            request: async options => {
                calls.push(options)
                if (options.method === 'DELETE') {
                    return { status: 204, statusText: 'No Content', headers: {}, body: '' }
                }
                if (options.url.endsWith('/missing')) {
                    return { status: 404, statusText: 'Not Found', headers: {}, body: '' }
                }
                return { status: 200, statusText: 'OK', headers: {}, body: JSON.stringify([{ id: 1, name: 'a' }]) }
            },
        }
        const sync = injector.get(ConfigSyncService)
        expect(await sync.getConfigs()).toEqual([{ id: 1, name: 'a' }])
        expect(calls[0]).toMatchObject({ method: 'GET', url: 'https://sync.example/api/1/configs', headers: { Authorization: 'Bearer t0k' } })
        await sync.createNewConfig('x')
        expect(calls[1]).toMatchObject({ method: 'POST', body: '{"name":"x"}', headers: { 'Content-Type': 'application/json' } })
        expect(await sync.deleteConfig(1)).toBeUndefined()
        await expect((sync as any).api.request('GET', '/missing')).rejects.toThrow('404')
    })

    /**
     * A sync server holding config 7; `revisions` false acts like a server that predates the header, `settings`
     * true like one with per-setting changes; pass another server's `remote` to share its config
     */
    function mockSyncServer (
        injector: Injector, revisions = true, settings = false,
        remote = { id: 7, name: 'c', content: 'remote: 1\n', last_used_with_version: null, created_at: '2026-12-01T00:00:00Z', modified_at: '2026-12-01T00:00:00.120000Z' },
    ) {
        const calls: any[] = []
        let tick = 0
        injector.get(Backend).http = {
            request: async options => {
                calls.push(options)
                if (options.method === 'PATCH' && options.url.endsWith('/settings')) {
                    if (!settings) {
                        return { status: 404, statusText: 'Not Found', headers: {}, body: '' }
                    }
                    const doc = yaml.load(remote.content) as any
                    if (doc?.encrypted) {
                        return { status: 409, statusText: 'Conflict', headers: {}, body: '{"code":"encrypted"}' }
                    }
                    const { changes } = JSON.parse(options.body!)
                    const content = JSON.stringify(applyChanges(doc ?? {}, changes))
                    if (content !== JSON.stringify(doc ?? {})) {
                        Object.assign(remote, { content, modified_at: `2026-12-02T00:00:0${++tick}Z` })
                    }
                } else if (options.method === 'PATCH') {
                    const expected = options.headers?.['X-Tabby-Expected-Revision']
                    if (revisions && expected !== undefined && expected !== remote.modified_at) {
                        return { status: 412, statusText: 'Precondition Failed', headers: {}, body: '{"code":"revision_changed"}' }
                    }
                    Object.assign(remote, JSON.parse(options.body!), { modified_at: `2026-12-02T00:00:0${++tick}Z` })
                }
                return { status: 200, statusText: 'OK', headers: {}, body: JSON.stringify(remote) }
            },
        }
        return {
            remote,
            calls,
            patches: () => calls.filter(c => c.method === 'PATCH' && !c.url.endsWith('/settings')),
            settingPatches: () => calls.filter(c => c.method === 'PATCH' && c.url.endsWith('/settings')).map(c => JSON.parse(c.body).changes),
        }
    }

    const syncedConfig = 'enableWelcomeTab: false\nconfigSync:\n  host: https://sync.example\n  token: t0k\n  configID: 7\n  auto: false\n'

    it('sends the revision it last saw with each upload, as the server wrote it', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const server = mockSyncServer(injector)
        const sync = injector.get(ConfigSyncService)
        sync.setConfig({ ...server.remote })
        expect(await sync.upload()).toBe(true)
        expect(server.patches()[0].headers['X-Tabby-Expected-Revision']).toBe('2026-12-01T00:00:00.120000Z')
        // Nothing changed since: nothing to send
        expect(await sync.upload()).toBe(true)
        expect(server.calls.filter(c => c.method === 'PATCH')).toHaveLength(1)
        const config = injector.get(ConfigService)
        config.store.enableWelcomeTab = true
        await config.save()
        // This server has no per-setting changes, so the whole config goes
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toHaveLength(1)
        expect(server.patches()[1].headers['X-Tabby-Expected-Revision']).toBe('2026-12-02T00:00:01Z')
        config.store.enableWelcomeTab = false
        await config.save()
        // Remembered: no second try at per-setting changes
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toHaveLength(1)
        expect(server.patches()).toHaveLength(3)
    })

    it('asks which copy to keep when the remote changed since a sync it has no base for', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const server = mockSyncServer(injector)
        const sync = injector.get(ConfigSyncService)
        const notices: string[] = []
        injector.get(NotificationsService).info = (text: string) => { notices.push(text) }
        const answers = [2, 1]
        const ask = vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockImplementation(async () => ({ response: answers.shift()! }))
        sync.setConfig({ ...server.remote })
        // Another client uploads in between
        Object.assign(server.remote, { content: 'remote: 2\n', modified_at: '2026-12-01T00:05:00Z' })

        // Cancelled: nothing changes on either side
        expect(await sync.upload()).toBe(false)
        expect(storedConfig().remote).toBeUndefined()
        expect(server.remote.content).toBe('remote: 2\n')

        expect(await sync.upload()).toBe(false)
        expect(ask).toHaveBeenCalledTimes(2)
        expect(server.patches()).toHaveLength(2)
        expect(storedConfig().remote).toBe(2)
        expect(storedConfig().configSync.configID).toBe(7)
        expect(notices).toEqual(['The synced config was changed elsewhere and has been downloaded'])

        // The downloaded revision is the one the next upload expects
        expect(await sync.upload()).toBe(true)
        expect(server.patches()[2].headers['X-Tabby-Expected-Revision']).toBe('2026-12-01T00:05:00Z')
    })

    it('keeps the local config when told to, overwriting the remote one', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const server = mockSyncServer(injector)
        const sync = injector.get(ConfigSyncService)
        vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        sync.setConfig({ ...server.remote })
        Object.assign(server.remote, { content: 'remote: 2\n', modified_at: '2026-12-01T00:05:00Z' })
        expect(await sync.upload()).toBe(true)
        expect(server.patches()[1].headers['X-Tabby-Expected-Revision']).toBe('2026-12-01T00:05:00Z')
        expect(yaml.load(server.remote.content)).not.toHaveProperty('remote')
    })

    it('expects the revision it just read when none is known yet', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const server = mockSyncServer(injector)
        expect(await injector.get(ConfigSyncService).upload()).toBe(true)
        expect(server.patches()[0].headers['X-Tabby-Expected-Revision']).toBe('2026-12-01T00:00:00.120000Z')
    })

    /** Data outside config.yaml, as highlighting.yaml is */
    class FakePart extends ConfigSyncPartProvider {
        key = 'fakePart'
        title = 'Sync fake'
        data: unknown = ['local']
        written: unknown[] = []
        changes = new Subject<void>()
        get changed$ () { return this.changes }
        async read () { return this.data }
        async write (data: unknown) { this.written.push(data) }
    }

    it('carries data kept outside the config, and leaves it out of config.yaml', async () => {
        const injector = await boot(syncedConfig, [
            { provide: HostAppService, useClass: LinuxHostApp },
            { provide: ConfigSyncPartProvider, useClass: FakePart, multi: true },
        ])
        const server = mockSyncServer(injector)
        const sync = injector.get(ConfigSyncService)
        const part = sync.parts.find(p => p.key === 'fakePart') as FakePart
        sync.setConfig({ ...server.remote })
        expect(await sync.upload()).toBe(true)
        expect((yaml.load(server.remote.content) as any).fakePart).toEqual(['local'])

        Object.assign(server.remote, { content: 'remote: 3\nfakePart: [remote]\n', modified_at: '2026-12-03T00:00:00Z' })
        await sync.download()
        expect(part.written).toEqual([['remote']])
        expect(storedConfig().remote).toBe(3)
        expect(storedConfig().fakePart).toBeUndefined()

        // A document from a client that doesn't know the part leaves the local data alone
        Object.assign(server.remote, { content: 'remote: 4\n', modified_at: '2026-12-04T00:00:00Z' })
        await sync.download()
        expect(part.written).toHaveLength(1)

        // Turned off, the remote copy is kept on upload and ignored on download
        injector.get(ConfigService).store.configSync.parts.fakePart = false
        Object.assign(server.remote, { content: 'fakePart: [other]\n', modified_at: '2026-12-05T00:00:00Z' })
        sync.setConfig({ ...server.remote })
        expect(await sync.upload()).toBe(true)
        expect((yaml.load(server.remote.content) as any).fakePart).toEqual(['other'])
        await sync.download()
        expect(part.written).toHaveLength(1)
    })

    it('encrypts the parts with the vault when the config is encrypted', async () => {
        const injector = await boot(syncedConfig, [
            { provide: HostAppService, useClass: LinuxHostApp },
            { provide: ConfigSyncPartProvider, useClass: FakePart, multi: true },
        ])
        const vault = injector.get(VaultService)
        vault.load = async () => ({ config: {}, secrets: [] })
        vault.encrypt = async v => ({ sealed: JSON.stringify(v) }) as any
        vault.decrypt = async (stored: any) => JSON.parse(stored.sealed)
        const sync = injector.get(ConfigSyncService)
        const part = sync.parts.find(p => p.key === 'fakePart') as FakePart

        const data: any = { encrypted: true, vault: {} }
        await (sync as any).addPartsForUpload(data, {})
        expect(data.fakePart).toBeUndefined()
        expect(JSON.parse(data.encryptedSyncParts.sealed)).toEqual({ config: { fakePart: ['local'] }, secrets: [] })

        const taken = await (sync as any).takePartsFromDownload(data)
        expect(taken).toEqual([[part, ['local']]])
        expect(data.encryptedSyncParts).toBeUndefined()
    })

    it('never decrypts the remote parts into a plaintext upload', async () => {
        const injector = await boot(syncedConfig, [
            { provide: HostAppService, useClass: LinuxHostApp },
            { provide: ConfigSyncPartProvider, useClass: FakePart, multi: true },
        ])
        const server = mockSyncServer(injector)
        const vault = injector.get(VaultService)
        const decrypt = vi.fn(async () => { throw new Error('cancelled') })
        vault.decrypt = decrypt
        injector.get(ConfigService).store.configSync.parts.fakePart = false
        const remoteContent = 'encrypted: true\nvault: {}\nencryptedSyncParts: { sealed: x }\n'
        Object.assign(server.remote, { content: remoteContent })
        const sync = injector.get(ConfigSyncService)
        sync.setConfig({ ...server.remote })
        // Another machine wrote meanwhile; there is no base, so the user keeps this config
        Object.assign(server.remote, { modified_at: '2026-12-01T00:05:00Z' })
        vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        expect(await sync.upload()).toBe(true)
        const uploaded = yaml.load(server.remote.content) as any
        expect(uploaded.encryptedSyncParts).toBeUndefined()
        expect(uploaded.fakePart).toBeUndefined()
        expect(decrypt).not.toHaveBeenCalled()
    })

    it('leaves out the remote parts it can\'t decrypt', async () => {
        const injector = await boot(syncedConfig, [
            { provide: HostAppService, useClass: LinuxHostApp },
            { provide: ConfigSyncPartProvider, useClass: FakePart, multi: true },
        ])
        const vault = injector.get(VaultService)
        vault.load = async () => ({ config: {}, secrets: [] })
        vault.encrypt = async v => ({ sealed: JSON.stringify(v) }) as any
        vault.decrypt = async () => { throw new Error('wrong passphrase') }
        const sync = injector.get(ConfigSyncService)
        ;(sync.parts.find(p => p.key === 'fakePart') as FakePart).data = null
        const data: any = { encrypted: true, vault: {} }
        await (sync as any).addPartsForUpload(data, { encrypted: true, encryptedSyncParts: { sealed: 'x' } })
        expect(data.encryptedSyncParts).toBeUndefined()
    })

    it('keeps uploading to a server that ignores the revision', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const server = mockSyncServer(injector, false)
        const sync = injector.get(ConfigSyncService)
        sync.setConfig({ ...server.remote })
        Object.assign(server.remote, { modified_at: '2026-12-01T00:05:00Z' })
        expect(await sync.upload()).toBe(true)
        expect(server.remote.content).toContain('enableWelcomeTab: false')
    })

    /** A config folder in memory, for the sync base file */
    let fileTick = 0
    const mtimes = new Map<string, number>()
    const fileReads: string[] = []
    function fakeConfigDir (injector: Injector, files = new Map<string, string>()): Map<string, string> {
        const backend = injector.get(Backend)
        backend.config = { ...backend.config, dir: async () => '/cfg' }
        backend.fs = {
            ...backend.fs,
            exists: async (path: string) => files.has(path),
            stat: async (path: string) => {
                if (!files.has(path)) {
                    throw new Error('not found')
                }
                return { isFile: true, isDirectory: false, isSymlink: false, size: files.get(path)!.length, mode: 0o600, mtime: mtimes.get(path)! }
            },
            readTextFile: async (path: string) => {
                fileReads.push(path)
                return files.get(path)!
            },
            writeFile: async (path: string, data: Uint8Array|string) => {
                files.set(path, String(data))
                mtimes.set(path, ++fileTick)
            },
            remove: async (path: string) => { files.delete(path) },
        }
        return files
    }

    async function editLocal (injector: Injector, edit: (doc: any) => void): Promise<void> {
        const doc = storedConfig()
        edit(doc)
        await injector.get(ConfigService).writeRaw(yaml.dump(doc))
    }

    let otherClientTick = 0
    /** Another machine's per-setting upload */
    function editRemote (remote: { content: string, modified_at: string }, changes: Change[]): void {
        remote.content = JSON.stringify(applyChanges(yaml.load(remote.content) ?? {}, changes))
        remote.modified_at = `2026-12-05T00:00:0${++otherClientTick}Z`
    }

    /** Synced once as a whole, so later syncs have a base */
    async function startSyncing (providers: any[] = [], configYaml = syncedConfig) {
        // From the start, as a desktop build has it
        browserBackend.config = { ...configApi, dir: async () => '/cfg' }
        const injector = await boot(configYaml, [{ provide: HostAppService, useClass: LinuxHostApp }, ...providers])
        const files = fakeConfigDir(injector)
        const server = mockSyncServer(injector, true, true)
        const sync = injector.get(ConfigSyncService)
        sync.setConfig({ ...server.remote })
        expect(await sync.upload()).toBe(true)
        expect(server.patches()).toHaveLength(1)
        return { injector, files, server, sync }
    }

    it('sends each changed setting on its own once a base is known', async () => {
        const { injector, files, server, sync } = await startSyncing()
        const stored = files.get('/cfg/config.sync-base.yaml')!
        expect(yaml.load(stored)).toMatchObject({ host: 'https://sync.example', configID: 7, document: { enableWelcomeTab: false } })
        expect(stored).not.toContain('t0k')

        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toEqual([[{ path: ['terminal'], value: { fontSize: 15 } }]])
        expect(server.patches()).toHaveLength(1)
        expect(yaml.load(server.remote.content)).toMatchObject({ enableWelcomeTab: false, terminal: { fontSize: 15 } })

        // Nothing changed: nothing sent
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toHaveLength(1)

        // After a restart the base comes back from its file
        ;(sync as any).bases.base = undefined
        await editLocal(injector, doc => { doc.terminal.fontSize = 16 })
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()[1]).toEqual([{ path: ['terminal', 'fontSize'], value: 16 }])
        expect(server.patches()).toHaveLength(1)
    })

    it('merges another machine\'s changes to other settings on download', async () => {
        const { injector, server, sync } = await startSyncing()
        editRemote(server.remote, [{ path: ['appearance', 'theme'], value: 'light' }])
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })

        await sync.download()
        expect(storedConfig()).toMatchObject({ appearance: { theme: 'light' }, terminal: { fontSize: 15 }, configSync: { configID: 7, token: 't0k' } })
        // The local change the remote copy lacked goes up on its own
        expect(server.settingPatches()).toEqual([[{ path: ['terminal'], value: { fontSize: 15 } }]])
        expect(yaml.load(server.remote.content)).toMatchObject({ appearance: { theme: 'light' }, terminal: { fontSize: 15 } })
        expect(server.patches()).toHaveLength(1)
    })

    it('keeps the local value of a setting both machines changed', async () => {
        const { injector, server, sync } = await startSyncing([], `${syncedConfig}terminal:\n  fontSize: 12\n  font: Mono\n`)
        editRemote(server.remote, [{ path: ['terminal', 'fontSize'], value: 20 }, { path: ['terminal', 'font'], value: 'Hack' }])
        await editLocal(injector, doc => { doc.terminal.fontSize = 14 })

        await sync.download()
        expect(storedConfig().terminal).toEqual({ fontSize: 14, font: 'Hack' })
        expect(yaml.load(server.remote.content)).toMatchObject({ terminal: { fontSize: 14, font: 'Hack' } })
    })

    it('takes in the changes that land on the server along with an upload', async () => {
        const { injector, server, sync } = await startSyncing()
        editRemote(server.remote, [{ path: ['appearance', 'theme'], value: 'light' }])
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })

        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toEqual([[{ path: ['terminal'], value: { fontSize: 15 } }]])
        expect(storedConfig()).toMatchObject({ appearance: { theme: 'light' }, terminal: { fontSize: 15 } })
        // The merged document is the new base: nothing left to send
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toHaveLength(1)
    })

    it('leaves out the optional parts that are turned off, both ways', async () => {
        const { injector, server, sync } = await startSyncing([], `${syncedConfig}appearance:\n  theme: dark\n`)
        await editLocal(injector, doc => { doc.configSync.parts = { appearance: false } })
        editRemote(server.remote, [{ path: ['appearance', 'theme'], value: 'light' }])
        await editLocal(injector, doc => { doc.appearance.theme = 'local'; doc.terminal = { fontSize: 15 } })

        await sync.download()
        expect(storedConfig().appearance.theme).toBe('local')
        expect(server.settingPatches()).toEqual([[{ path: ['terminal'], value: { fontSize: 15 } }]])
        expect(yaml.load(server.remote.content)).toMatchObject({ appearance: { theme: 'light' } })
    })

    it('syncs parts kept outside the config per setting too', async () => {
        const { server, sync } = await startSyncing([{ provide: ConfigSyncPartProvider, useClass: FakePart, multi: true }])
        const part = sync.parts.find(p => p.key === 'fakePart') as FakePart
        expect((yaml.load(server.remote.content) as any).fakePart).toEqual(['local'])

        part.data = ['local', 'more']
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toEqual([[{ path: ['fakePart'], value: ['local', 'more'] }]])

        editRemote(server.remote, [{ path: ['fakePart'], value: ['remote'] }])
        await sync.download()
        expect(part.written).toEqual([['remote']])
        expect(storedConfig().fakePart).toBeUndefined()
    })

    it('keeps the synced copy of a part that has nothing to send', async () => {
        const { server, sync } = await startSyncing([{ provide: ConfigSyncPartProvider, useClass: FakePart, multi: true }])
        const part = sync.parts.find(p => p.key === 'fakePart') as FakePart
        part.data = null
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toEqual([])

        // A whole upload too
        ;(sync as any).wholeDocumentHosts.add('https://sync.example')
        expect(await sync.upload()).toBe(true)
        expect(server.patches()).toHaveLength(2)
        expect((yaml.load(server.remote.content) as any).fakePart).toEqual(['local'])
    })

    it('uploads the whole config over an empty synced copy with a part not synced', async () => {
        const { injector, server, sync } = await startSyncing()
        await editLocal(injector, doc => {
            doc.terminal = { fontSize: 15 }
            doc.configSync.parts = { ...doc.configSync.parts, hotkeys: false }
        })
        ;(sync as any).wholeDocumentHosts.add('https://sync.example')
        server.remote.content = ''
        expect(await sync.upload()).toBe(true)
        expect(yaml.load(server.remote.content)).toMatchObject({ terminal: { fontSize: 15 } })
    })

    it('uploads the whole config when the server can\'t merge it', async () => {
        const { injector, server, sync } = await startSyncing()
        // Encrypted by another machine meanwhile, under the revision this one knows
        server.remote.content = 'encrypted: true\nvault: {}\n'
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toHaveLength(1)
        expect(server.patches()).toHaveLength(2)
        expect(yaml.load(server.remote.content)).toMatchObject({ terminal: { fontSize: 15 } })
    })

    it('merges a whole document with the base when both sides changed', async () => {
        const { injector, server, sync } = await startSyncing()
        ;(sync as any).wholeDocumentHosts.add('https://sync.example')
        editRemote(server.remote, [{ path: ['appearance', 'theme'], value: 'light' }])
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        expect(await sync.upload()).toBe(true)
        const both = { appearance: { theme: 'light' }, terminal: { fontSize: 15 } }
        expect(storedConfig()).toMatchObject(both)
        expect(yaml.load(server.remote.content)).toMatchObject(both)
    })

    it('says the remote changed again when a merged upload is refused', async () => {
        const { injector, server, sync } = await startSyncing()
        ;(sync as any).wholeDocumentHosts.add('https://sync.example')
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        // Another machine writes before each of this one's whole uploads
        const backend = injector.get(Backend)
        const request = backend.http.request
        backend.http = {
            request: async options => {
                if (options.method === 'PATCH') {
                    editRemote(server.remote, [{ path: ['appearance', 'theme'], value: `t${otherClientTick}` }])
                }
                return request(options)
            },
        }
        const ask = vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 2 })
        expect(await sync.upload()).toBe(false)
        expect(ask).toHaveBeenCalledTimes(1)
        expect(ask.mock.calls[0][0].detail).toMatch(/^It changed again since the last sync/)
    })

    const seal = (v: unknown) => ({ sealed: JSON.stringify(v) }) as any
    const open = (stored: any) => JSON.parse(stored.sealed)

    /** Encrypts the config with a vault that only pretends to, holding one secret */
    async function encryptConfig (injector: Injector): Promise<void> {
        const vault = injector.get(VaultService)
        vault.encrypt = async v => seal(v)
        vault.decrypt = async stored => open(stored)
        vault.load = async () => vault.store ? open(vault.store) : null
        const config = injector.get(ConfigService)
        vault.store = seal({ config: {}, secrets: [{ type: 'ssh:password', key: { host: 'a' }, value: '1' }] })
        config.store.vault = vault.store
        config.store.encrypted = true
        await config.save()
    }

    it('merges an encrypted config, its secrets and parts with the base when both sides changed', async () => {
        const { injector, server, sync } = await startSyncing([{ provide: ConfigSyncPartProvider, useClass: FakePart, multi: true }])
        const part = sync.parts.find(p => p.key === 'fakePart') as FakePart
        const config = injector.get(ConfigService)
        await encryptConfig(injector)
        expect(await sync.upload()).toBe(true)
        expect(yaml.load(server.remote.content)).toMatchObject({ encrypted: true })

        // Another machine changes a setting, a secret and the part
        const remoteDoc = yaml.load(server.remote.content) as any
        const remoteVault = open(remoteDoc.vault)
        remoteVault.config.appearance = { ...remoteVault.config.appearance, theme: 'light' }
        remoteVault.secrets.push({ type: 'ssh:password', key: { host: 'b' }, value: '2' })
        remoteDoc.vault = seal(remoteVault)
        remoteDoc.encryptedSyncParts = seal({ config: { fakePart: ['remote'] }, secrets: [] })
        Object.assign(server.remote, { content: JSON.stringify(remoteDoc), modified_at: '2026-12-06T00:00:00Z' })

        config.store.terminal.fontSize = 17
        await config.save()
        expect(await sync.upload()).toBe(true)
        expect(config.store.appearance.theme).toBe('light')
        expect(config.store.terminal.fontSize).toBe(17)
        expect(open(config.store.vault).secrets.map((s: any) => s.key.host)).toEqual(['a', 'b'])
        expect(part.written).toEqual([['remote']])
        const uploaded = open((yaml.load(server.remote.content) as any).vault)
        expect(uploaded.config).toMatchObject({ appearance: { theme: 'light' }, terminal: { fontSize: 17 } })
        expect(uploaded.secrets).toHaveLength(2)
    })

    const password = (host: string) => ({ type: 'ssh:password', key: { host }, value: host })
    const hosts = (stored: any) => open(stored).secrets.map((x: any) => x.key.host).sort()

    /** An encrypted config synced once, then given secret `b` on another machine */
    async function startEncryptedMerge () {
        const started = await startSyncing()
        await encryptConfig(started.injector)
        expect(await started.sync.upload()).toBe(true)
        const { remote } = started.server
        const doc = yaml.load(remote.content) as any
        const content = open(doc.vault)
        content.secrets.push(password('b'))
        doc.vault = seal(content)
        Object.assign(remote, { content: JSON.stringify(doc), modified_at: '2026-12-06T00:00:00Z' })
        const config = started.injector.get(ConfigService)
        config.store.terminal.fontSize = 17
        await config.save()
        const vault = started.injector.get(VaultService)
        // The pretend vault needs no passphrase
        ;(vault as any).unlock = async () => null
        return { ...started, config, vault, platform: started.injector.get(PlatformService), remoteVault: doc.vault }
    }

    it.each(['opening the synced vault', 'writing the merged config'])('keeps a secret saved while an encrypted merge is %s', async step => {
        const { sync, server, config, vault, platform, remoteVault } = await startEncryptedMerge()
        let added: Promise<void>|undefined
        const save = () => { added ??= vault.addSecret(password('c')) }
        if (step === 'opening the synced vault') {
            vault.decrypt = async (stored: any) => {
                if (stored.sealed === remoteVault.sealed) {
                    save()
                }
                return open(stored)
            }
        } else {
            const write = platform.saveConfig.bind(platform)
            platform.saveConfig = async content => {
                if (hosts((yaml.load(content) as any).vault).includes('b')) {
                    save()
                }
                return write(content)
            }
        }
        expect(await sync.upload()).toBe(true)
        expect(added).toBeDefined()
        await added
        await config.save()
        expect(hosts(config.store.vault)).toEqual(['a', 'b', 'c'])
        expect(hosts(storedConfig().vault)).toEqual(['a', 'b', 'c'])
        expect(config.store.terminal.fontSize).toBe(17)
        expect(await sync.upload()).toBe(true)
        expect(hosts((yaml.load(server.remote.content) as any).vault)).toEqual(['a', 'b', 'c'])
    })

    it.each(['cancelled', 'failed'])('leaves the vault as it was after a %s encrypted merge', async how => {
        const { sync, config, vault, platform, remoteVault } = await startEncryptedMerge()
        const write = platform.saveConfig.bind(platform)
        if (how === 'cancelled') {
            vi.spyOn(platform, 'showMessageBox').mockResolvedValue({ response: 2 })
            vault.decrypt = async (stored: any) => stored.sealed === remoteVault.sealed ? Promise.reject(new Error('Vault unlock cancelled')) : open(stored)
            expect(await sync.upload()).toBe(false)
        } else {
            platform.saveConfig = async content => {
                if (hosts((yaml.load(content) as any).vault).includes('b')) {
                    throw new Error('disk full')
                }
                return write(content)
            }
            await expect(sync.upload()).rejects.toThrow('disk full')
        }
        expect(hosts(vault.store)).toEqual(['a'])
        await vault.addSecret(password('c'))
        await config.save()
        expect(hosts(storedConfig().vault)).toEqual(['a', 'c'])
    })

    /** A plaintext config whose pretend vault holds `a` */
    async function givePlainVault (injector: Injector) {
        const vault = injector.get(VaultService)
        const config = injector.get(ConfigService)
        vault.encrypt = async v => seal(v)
        vault.decrypt = async stored => open(stored)
        vault.load = async () => vault.store ? open(vault.store) : null
        ;(vault as any).unlock = async () => null
        vault.store = seal({ config: {}, secrets: [password('a')] })
        config.store.vault = vault.store
        await config.save()
        return { vault, config }
    }

    /** Runs `fn` as sync writes a config with the remote theme */
    function whileWriting (injector: Injector, fn: () => void): void {
        const platform = injector.get(PlatformService)
        const write = platform.saveConfig.bind(platform)
        platform.saveConfig = async content => {
            if ((yaml.load(content) as any).appearance?.theme === 'light') {
                fn()
            }
            await write(content)
            // A real disk leaves time for more
            await new Promise(resolve => setTimeout(resolve, 20))
        }
    }

    it.each(['reading the local parts', 'writing the config'])('keeps a secret saved while a plaintext merge is %s', async step => {
        const { injector, server, sync } = await startSyncing([{ provide: ConfigSyncPartProvider, useClass: FakePart, multi: true }])
        const { vault, config } = await givePlainVault(injector)
        expect(await sync.upload()).toBe(true)
        editRemote(server.remote, [{ path: ['appearance', 'theme'], value: 'light' }])
        let added: Promise<void>|undefined
        const save = () => added ??= vault.addSecret(password('c'))
        if (step === 'writing the config') {
            whileWriting(injector, save)
        } else {
            const part = sync.parts.find(p => p.key === 'fakePart')!
            const read = part.read.bind(part)
            part.read = async () => {
                await save()
                return read()
            }
        }
        await sync.download()
        expect(added).toBeDefined()
        await added
        await config.save()
        expect(config.store.appearance.theme).toBe('light')
        expect(hosts(vault.store)).toEqual(['a', 'c'])
        expect(hosts(storedConfig().vault)).toEqual(['a', 'c'])
        expect(await sync.upload()).toBe(true)
        expect(hosts((yaml.load(server.remote.content) as any).vault)).toEqual(['a', 'c'])
    })

    /** Local vault with `a`, and a whole document to download whose vault holds `b` */
    async function startWholeDownload (configYaml = syncedConfig) {
        const injector = await boot(configYaml, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const server = mockSyncServer(injector)
        const local = await givePlainVault(injector)
        server.remote.content = JSON.stringify({ appearance: { theme: 'light' }, vault: seal({ config: {}, secrets: [password('b')] }) })
        const sync = injector.get(ConfigSyncService)
        sync.setConfig({ ...server.remote })
        return { injector, sync, ...local }
    }

    it('keeps a secret saved while a whole config is downloaded without its vault', async () => {
        const { injector, sync, vault, config } = await startWholeDownload(`${syncedConfig}  parts:\n    vault: false\n`)
        let added: Promise<void>|undefined
        whileWriting(injector, () => { added ??= vault.addSecret(password('c')) })
        await sync.download()
        expect(added).toBeDefined()
        await added
        await config.save()
        expect(config.store.appearance.theme).toBe('light')
        expect(hosts(vault.store)).toEqual(['a', 'c'])
        expect(hosts(storedConfig().vault)).toEqual(['a', 'c'])
    })

    it('replaces the vault with a downloaded one despite a change under way, and adds later ones to it', async () => {
        const { injector, sync, vault, config } = await startWholeDownload()
        vault.encrypt = async v => {
            if (v.secrets.some((x: any) => x.key.host === 'early')) {
                await new Promise(resolve => setTimeout(resolve, 200))
            }
            return seal(v)
        }
        const early = vault.addSecret(password('early'))
        let late: Promise<void>|undefined
        whileWriting(injector, () => { late ??= vault.addSecret(password('late')) })
        await sync.download()
        expect(late).toBeDefined()
        await Promise.all([early, late])
        await config.save()
        expect(hosts(vault.store)).toEqual(['b', 'late'])
        expect(hosts(storedConfig().vault)).toEqual(['b', 'late'])
    })

    it('leaves the vault as it was after a failed download', async () => {
        const { injector, sync, vault } = await startWholeDownload()
        whileWriting(injector, () => { throw new Error('disk full') })
        await expect(sync.download()).rejects.toThrow('disk full')
        expect(hosts(vault.store)).toEqual(['a'])
        await vault.addSecret(password('c'))
        expect(hosts(vault.store)).toEqual(['a', 'c'])
    })

    it('removes the plaintext base once it can no longer be used', async () => {
        const { injector, files, server, sync } = await startSyncing()
        const config = injector.get(ConfigService)
        const hasBase = async () => {
            await (sync as any).enqueue(async () => null)
            return files.has('/cfg/config.sync-base.yaml')
        }
        const change = async (edit: () => void) => {
            edit()
            await config.save()
            return hasBase()
        }
        const rebase = async () => {
            sync.setConfig({ ...server.remote })
            expect(await sync.upload()).toBe(true)
            expect(await hasBase()).toBe(true)
        }

        expect(await change(() => { config.store.terminal.fontSize = 13 })).toBe(true)
        for (const [key, value] of [['token', 'other'], ['host', 'https://other.example'], ['configID', 8], ['token', '']] as const) {
            const before = config.store.configSync[key]
            expect(await change(() => { config.store.configSync[key] = value })).toBe(false)
            await change(() => { config.store.configSync[key] = before })
            await rebase()
        }
        await encryptConfig(injector)
        expect(await hasBase()).toBe(false)
    })

    it('starts over with a whole document when another config is picked', async () => {
        const { injector, files, server, sync } = await startSyncing()
        sync.setConfig({ ...server.remote })
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toHaveLength(0)
        expect(server.patches()).toHaveLength(2)
        expect(files.has('/cfg/config.sync-base.yaml')).toBe(true)
    })

    /** Counts the keychain reads, then lets time pass */
    function countKeychainReads (injector: Injector): { reads: () => number } {
        const keychain = injector.get(Backend).keychain
        let reads = 0
        injector.get(Backend).keychain = { ...keychain, get: async (service, account) => { reads++; return keychain.get(service, account) } }
        return { reads: () => reads }
    }

    it('reads no keychain on config saves without sync set up', async () => {
        const injector = await boot('enableWelcomeTab: false\n', [{ provide: HostAppService, useClass: LinuxHostApp }])
        fakeKeychain(injector)
        const { reads } = countKeychainReads(injector)
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
            const config = injector.get(ConfigService)
            for (let i = 0; i < 5; i++) {
                config.store.terminal.fontSize = 10 + i
                await config.save()
            }
            await vi.advanceTimersByTimeAsync(5000)
            expect(reads()).toBe(0)
        } finally {
            vi.useRealTimers()
        }
    })

    it('uploads a burst of saves once, and reads the keychain at most every 30 s', async () => {
        const { injector, server, sync } = await startSyncing()
        const items = fakeKeychain(injector)
        const config = injector.get(ConfigService)
        await sync.setToken('t0k')
        // Only this app's: those of earlier tests still run on the same backend, and see the clock jump
        const reads = vi.spyOn((sync as any).api.keychainToken, 'read')
        config.store.configSync.auto = true
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        try {
            for (let i = 0; i < 5; i++) {
                config.store.terminal.fontSize = 20 + i
                await config.save()
                await vi.advanceTimersByTimeAsync(200)
            }
            expect(server.settingPatches()).toHaveLength(0)
            await vi.advanceTimersByTimeAsync(1000)
            await (sync as any).enqueue(async () => null)
            expect(server.settingPatches()).toEqual([[{ path: ['terminal'], value: { fontSize: 24 } }]])
            expect(reads).not.toHaveBeenCalled()

            // Another window clears the token: seen once the throttle runs out
            items.clear()
            await vi.advanceTimersByTimeAsync(30000)
            config.store.terminal.fontSize = 30
            await config.save()
            await vi.advanceTimersByTimeAsync(1000)
            await (sync as any).enqueue(async () => null)
            expect(reads).toHaveBeenCalledTimes(1)
            expect(sync.isEnabled()).toBe(false)
            expect(server.settingPatches()).toHaveLength(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('reads the keychain once for token refreshes that overlap', async () => {
        const { injector, sync } = await startSyncing()
        fakeKeychain(injector)
        await sync.setToken('t0k')
        const { reads } = countKeychainReads(injector)
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            await vi.advanceTimersByTimeAsync(30000)
            const api = (sync as any).api
            await Promise.all([api.refreshToken(), api.refreshToken(), api.refreshToken()])
            expect(reads()).toBe(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('uploads nothing more after writing a merge into the config', async () => {
        const { injector, server, sync } = await startSyncing([], `${syncedConfig.replace('auto: false', 'auto: true')}`)
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
            editRemote(server.remote, [{ path: ['appearance', 'theme'], value: 'light' }])
            const doUpload = vi.spyOn(sync as any, 'doUpload')
            await sync.download()
            expect(storedConfig().appearance.theme).toBe('light')
            const calls = server.calls.length
            await vi.advanceTimersByTimeAsync(5000)
            await (sync as any).enqueue(async () => null)
            expect(server.calls).toHaveLength(calls)
            expect(doUpload).not.toHaveBeenCalled()
            // A local edit still goes up
            await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
            await vi.advanceTimersByTimeAsync(1000)
            await (sync as any).enqueue(async () => null)
            expect(server.settingPatches()).toEqual([[{ path: ['terminal'], value: { fontSize: 15 } }]])
        } finally {
            vi.useRealTimers()
        }
    })

    it('reads the base file again only when it changed, and the config not at all', async () => {
        const { injector, files, sync } = await startSyncing()
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        const loadConfig = vi.spyOn(injector.get(PlatformService), 'loadConfig')
        fileReads.length = 0
        expect(await sync.upload()).toBe(true)
        expect(await sync.upload()).toBe(true)
        expect(fileReads).toEqual([])
        expect(loadConfig).not.toHaveBeenCalled()

        // Another window's sync
        const path = '/cfg/config.sync-base.yaml'
        const stored = yaml.load(files.get(path)!) as any
        stored.document.terminal.fontSize = 99
        files.set(path, serializeConfig(stored))
        mtimes.set(path, ++fileTick)
        expect(await sync.upload()).toBe(true)
        expect(fileReads).toEqual([path])
    })

    it('diffs against the base another window left', async () => {
        const first = await startSyncing([], `${syncedConfig}terminal:\n  fontSize: 12\n`)
        // A second window: same config file, base file and server
        const injector = await boot(localStorage.getItem(CONFIG_STORAGE_KEY)!,[{ provide: HostAppService, useClass: LinuxHostApp }])
        fakeConfigDir(injector, first.files)
        const server = mockSyncServer(injector, true, true, first.server.remote)
        const sync = injector.get(ConfigSyncService)
        expect(await sync.upload()).toBe(true)

        editRemote(first.server.remote, [{ path: ['terminal', 'fontSize'], value: 20 }])
        await first.sync.download()
        expect(storedConfig().terminal.fontSize).toBe(20)
        editRemote(first.server.remote, [{ path: ['terminal', 'fontSize'], value: 30 }])

        await editLocal(injector, doc => { doc.appearance = { theme: 'light' } })
        expect(await sync.upload()).toBe(true)
        expect(server.settingPatches()).toEqual([[{ path: ['appearance'], value: { theme: 'light' } }]])
        expect(yaml.load(first.server.remote.content)).toMatchObject({ terminal: { fontSize: 30 }, appearance: { theme: 'light' } })
    })

    /** A keychain in memory; `broken` makes writes fail, as a locked or missing keychain does */
    function fakeKeychain (injector: Injector, broken = false, items = new Map<string, string>()): Map<string, string> {
        injector.get(Backend).keychain = {
            get: async (service, account) => items.get(`${service}/${account}`) ?? null,
            set: async (service, account, password) => {
                if (broken) {
                    throw new Error('locked')
                }
                items.set(`${service}/${account}`, password)
            },
            delete: async (service, account) => items.delete(`${service}/${account}`),
        }
        return items
    }

    it('moves the sync token from the config to the system keychain', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const items = fakeKeychain(injector)
        const sync = injector.get(ConfigSyncService)
        const server = mockSyncServer(injector, true, true)
        const logged: any[] = []
        for (const level of ['debug', 'info', 'warn', 'error', 'log']) {
            (sync as any).logger[level] = (...args: any[]) => logged.push(...args)
        }
        await (sync as any).api.migrateToken()
        const account = await syncTokenAccount('https://sync.example', '')
        expect([...items.keys()]).toEqual([`tabby-config-sync/${account}`])
        expect(items.get(`tabby-config-sync/${account}`)).toBe('t0k')
        expect(storedConfig().configSync.token).toBeUndefined()
        expect(localStorage.getItem(CONFIG_STORAGE_KEY)).not.toContain('t0k')
        expect(sync.isEnabled()).toBe(true)
        expect(await sync.getConfig(7)).toMatchObject({ id: 7 })
        expect(server.calls[0].headers.Authorization).toBe('Bearer t0k')
        expect(server.calls[0].url).not.toContain('t0k')
        expect(JSON.stringify(logged)).not.toContain('t0k')

        // Replaced and cleared from the settings
        await sync.setToken('n3w')
        expect(items.get(`tabby-config-sync/${account}`)).toBe('n3w')
        expect(sync.getToken()).toBe('n3w')
        await sync.setToken('')
        expect(items.size).toBe(0)
        expect(sync.getToken()).toBeNull()
        expect(sync.isEnabled()).toBe(false)
        expect(localStorage.getItem(CONFIG_STORAGE_KEY)).not.toContain('n3w')
    })

    /** A copy of Tabby with its own config folder, sharing the system keychain */
    async function copyWithConfigDir (dir: string, items: Map<string, string>, configYaml: string) {
        browserBackend.config = { ...configApi, dir: async () => dir }
        const injector = await boot(configYaml, [{ provide: HostAppService, useClass: LinuxHostApp }])
        fakeKeychain(injector, false, items)
        const sync = injector.get(ConfigSyncService)
        await (sync as any).api.migrateToken()
        return { injector, sync }
    }

    const hostOnly = (host: string) => `enableWelcomeTab: false\nconfigSync:\n  host: ${host}\n  configID: 7\n  auto: false\n`

    it('keeps a sync token per host and config folder', async () => {
        const items = new Map<string, string>()
        const installed = await copyWithConfigDir('/home/u/.config/tabby', items, hostOnly('https://a.example'))
        await installed.sync.setToken('tokenA')
        const portable = await copyWithConfigDir('/media/usb/tabby/data', items, hostOnly('https://b.example'))
        expect(portable.sync.getToken()).toBeNull()
        await portable.sync.setToken('tokenB')
        expect(items.size).toBe(2)
        expect(await installed.sync.reloadToken()).toBe('tokenA')
        expect(await portable.sync.reloadToken()).toBe('tokenB')

        // Pointed at another host, a copy has no token until one is set for it
        const config = installed.injector.get(ConfigService)
        config.store.configSync.host = 'https://b.example'
        expect(installed.sync.getToken()).toBeNull()
        expect(await installed.sync.reloadToken()).toBeNull()
        config.store.configSync.host = 'https://a.example/'
        expect(await installed.sync.reloadToken()).toBe('tokenA')
    })

    it('moves the token all copies shared to the first copy with a sync host, once', async () => {
        const items = new Map([['tabby-config-sync/token', 'shared']])
        // Not set up for sync: leaves it alone
        const unused = await copyWithConfigDir('/other', items, 'enableWelcomeTab: false\n')
        expect(unused.sync.getToken()).toBeNull()
        expect(items.get('tabby-config-sync/token')).toBe('shared')

        const first = await copyWithConfigDir('/home/u/.config/tabby', items, hostOnly('https://a.example'))
        expect(first.sync.getToken()).toBe('shared')
        expect(items.get('tabby-config-sync/token')).toBeUndefined()
        expect(items.get(`tabby-config-sync/${await syncTokenAccount('https://a.example', '/home/u/.config/tabby')}`)).toBe('shared')

        const second = await copyWithConfigDir('/media/usb/tabby/data', items, hostOnly('https://b.example'))
        expect(second.sync.getToken()).toBeNull()
        expect(second.sync.isEnabled()).toBe(false)
    })

    it('keeps the sync token in the config when the keychain fails', async () => {
        const injector = await boot(syncedConfig, [{ provide: HostAppService, useClass: LinuxHostApp }])
        fakeKeychain(injector, true)
        const sync = injector.get(ConfigSyncService)
        await expect((sync as any).api.migrateToken()).rejects.toThrow('locked')
        expect(storedConfig().configSync.token).toBe('t0k')
        expect(sync.getToken()).toBe('t0k')

        const errors: string[] = []
        injector.get(NotificationsService).error = (text: string) => { errors.push(text) }
        await sync.setToken('n3w')
        expect(storedConfig().configSync.token).toBe('n3w')
        expect(errors).toEqual(['The system keychain is unavailable, so the sync token is kept in the config file'])
    })

    it('does not log the uploaded config', async () => {
        const injector = await boot('enableWelcomeTab: false\nconfigSync:\n  host: https://sync.example\n  token: t0k\n')
        injector.get(Backend).http = {
            request: async () => ({ status: 200, statusText: 'OK', headers: {}, body: '{}' }),
        }
        const sync = injector.get(ConfigSyncService)
        const logged: any[] = []
        const logger = (sync as any).logger
        for (const level of ['debug', 'info', 'warn', 'error', 'log']) {
            logger[level] = (...args: any[]) => logged.push(...args)
        }
        await (sync as any).api.request('PATCH', '/api/1/configs/1', { data: { content: 'password: hunter2' } })
        expect(JSON.stringify(logged)).not.toContain('hunter2')
    })

    const webdavConfig = 'enableWelcomeTab: false\nconfigSync:\n  target: webdav\n  webdav:\n    url: https://cloud.example/dav/tabby/\n    username: ann\n  auto: false\n'

    /** Synced once with `Home.yaml` on a WebDAV server */
    async function startWebDAV (configYaml = webdavConfig) {
        browserBackend.config = { ...configApi, dir: async () => '/cfg' }
        const injector = await boot(configYaml, [{ provide: HostAppService, useClass: LinuxHostApp }])
        const files = fakeConfigDir(injector)
        const items = fakeKeychain(injector)
        const server = new FakeWebDAVServer()
        injector.get(Backend).http = server
        const sync = injector.get(ConfigSyncService)
        await sync.setToken('pw')
        sync.setConfig(await sync.createNewConfig('Home'))
        expect(await sync.upload()).toBe(true)
        const remote = () => yaml.load(server.files.get('Home.yaml')!.content) as any
        /** Another machine's per-setting upload */
        const edit = (changes: Change[]) => server.write('Home.yaml', yaml.dump(applyChanges(remote(), changes)))
        return { injector, files, items, server, sync, remote, edit }
    }

    it('syncs per setting with a WebDAV folder, merging another machine\'s changes', async () => {
        const { injector, files, server, sync, remote, edit } = await startWebDAV()
        expect(remote()).toEqual({ ...remote(), enableWelcomeTab: false })
        expect(remote()).not.toHaveProperty('configSync')
        expect(yaml.load(files.get('/cfg/config.sync-base.yaml')!)).toMatchObject({ host: 'webdav:ann@https://cloud.example/dav/tabby/', configID: 'Home.yaml' })
        expect(localStorage.getItem(CONFIG_STORAGE_KEY) + [...files.values()].join('')).not.toMatch(/\bpw\b/)

        edit([{ path: ['appearance', 'theme'], value: 'light' }])
        await editLocal(injector, doc => { doc.terminal = { fontSize: 15 } })
        expect(await sync.upload()).toBe(true)
        expect(remote()).toMatchObject({ appearance: { theme: 'light' }, terminal: { fontSize: 15 } })
        expect(storedConfig()).toMatchObject({ appearance: { theme: 'light' }, terminal: { fontSize: 15 }, configSync: { configID: 'Home.yaml' } })

        edit([{ path: ['terminal', 'fontSize'], value: 20 }])
        await sync.download()
        expect(storedConfig().terminal.fontSize).toBe(20)
        const puts = server.of('PUT').length
        expect(await sync.upload()).toBe(true)
        expect(server.of('PUT')).toHaveLength(puts)
    })

    it('keeps the base through a restart, whatever changes before the keychain answers', async () => {
        const first = await startWebDAV()
        const { files } = first
        const base = files.get('/cfg/config.sync-base.yaml')
        const { fs, http } = browserBackend
        let unlock = () => {}
        const locked = new Promise<void>(resolve => { unlock = resolve })
        Object.assign(browserBackend, {
            keychain: { ...browserBackend.keychain, get: async (service: string, account: string) => {
                await locked
                return first.items.get(`${service}/${account}`) ?? null
            } },
            http: first.server,
        })
        try {
            const injector = await boot(localStorage.getItem(CONFIG_STORAGE_KEY)!, [{ provide: HostAppService, useClass: LinuxHostApp }])
            fakeConfigDir(injector, files)
            await injector.get(ConfigService).save()
            unlock()
            const sync = injector.get(ConfigSyncService)
            await (sync as any).enqueue(async () => null)
            await (sync as any).enqueue(async () => null)
            expect(sync.isEnabled()).toBe(true)
            expect(files.get('/cfg/config.sync-base.yaml')).toBe(base)
        } finally {
            Object.assign(browserBackend, { fs, http })
        }
    })

    it('asks which copy to keep when a WebDAV file changed and there is no base', async () => {
        const { injector, server, sync } = await startWebDAV()
        const ask = vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 2 })
        const [listed] = await sync.getConfigs()
        sync.setConfig(listed)
        server.write('Home.yaml', 'remote: 2\n')
        expect(await sync.upload()).toBe(false)
        expect(ask).toHaveBeenCalledOnce()
        expect(server.files.get('Home.yaml')!.content).toBe('remote: 2\n')
        ask.mockResolvedValue({ response: 0 })
        expect(await sync.upload()).toBe(true)
        expect(server.files.get('Home.yaml')!.content).toContain('enableWelcomeTab: false')
    })

    it('never merges a broken WebDAV file into the local config', async () => {
        const { injector, server, sync } = await startWebDAV()
        const ask = vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 })
        for (const content of ['', 'a: [\n']) {
            server.write('Home.yaml', content)
            const before = storedConfig()
            await expect(sync.download()).rejects.toThrow('not a config')
            expect(storedConfig()).toEqual(before)
            await editLocal(injector, doc => { doc.edited = content })
            expect(await sync.upload()).toBe(true)
            expect(server.files.get('Home.yaml')!.content).toContain('edited')
        }
        expect(ask).toHaveBeenCalledTimes(2)
    })

    it('uploads and polls a WebDAV file on its own', async () => {
        const { injector, server, sync, remote, edit } = await startWebDAV()
        const config = injector.get(ConfigService)
        config.store.configSync.auto = true
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
            config.store.terminal.fontSize = 21
            await config.save()
            await vi.advanceTimersByTimeAsync(1000)
            await (sync as any).enqueue(async () => null)
            expect(remote().terminal.fontSize).toBe(21)

            ;(sync as any).autoSync()
            await vi.advanceTimersByTimeAsync(0)
            await (sync as any).enqueue(async () => null)
            const puts = server.of('PUT').length
            edit([{ path: ['terminal', 'fontSize'], value: 22 }])
            await vi.advanceTimersByTimeAsync(60000)
            await (sync as any).enqueue(async () => null)
            expect(config.store.terminal.fontSize).toBe(22)
            await vi.advanceTimersByTimeAsync(60000)
            expect(server.of('PUT')).toHaveLength(puts)
        } finally {
            config.store.configSync.auto = false
            vi.useRealTimers()
        }
    })

    it('forgets the picked config when the sync target or WebDAV server changes', async () => {
        const { injector, items, files, sync } = await startWebDAV()
        const { configSync } = injector.get(ConfigService).store
        expect(await sync.setWebDAVServer('https://cloud.example/dav/tabby', 'ann')).toBeNull()
        expect(configSync.configID).toBe('Home.yaml')

        expect(await sync.setWebDAVServer('https://bob:s3cret@other.example/dav', 'ann')).toBe('s3cret')
        expect(storedConfig().configSync).toMatchObject({ webdav: { url: 'https://other.example/dav/', username: 'bob' } })
        expect(localStorage.getItem(CONFIG_STORAGE_KEY)).not.toContain('s3cret')
        expect(configSync.configID).toBeNull()
        expect(sync.getToken()).toBeNull()
        await (sync as any).enqueue(async () => null)
        expect(files.size).toBe(0)

        await sync.setWebDAVServer('https://cloud.example/dav/tabby', 'ann')
        expect(await sync.reloadToken()).toBe('pw')
        configSync.configID = 'Home.yaml'
        await sync.setTarget('tabby-web')
        expect(configSync.configID).toBeNull()
        expect(sync.getToken()).toBeNull()
        expect(items.size).toBe(1)
    })

    it('sets up WebDAV from the settings page', async () => {
        const injector = await boot('enableWelcomeTab: false\n', [{ provide: HostAppService, useClass: LinuxHostApp }])
        fakeKeychain(injector)
        const server = new FakeWebDAVServer()
        server.write('Home.yaml', 'a: 1\n')
        injector.get(Backend).http = server
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <InjectorProvider value={injector}><ConfigSyncSettingsTab /></InjectorProvider>, root)
        try {
            const button = await until(() => [...root.querySelectorAll('button')].find(b => b.textContent === 'WebDAV'))
            expect(root.textContent).toContain('requires an instance of the Tabby Web service')
            button.click()
            const type = async (label: string, value: string) => {
                const input = await until(() => root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`), label)
                input.value = value
                input.dispatchEvent(new Event('input', { bubbles: true }))
                flush()
                input.dispatchEvent(new Event('change', { bubbles: true }))
            }
            await type('Folder address', 'https://cloud.example/dav/tabby')
            await until(() => storedConfig().configSync?.webdav?.url)
            await type('Username', 'ann')
            await type('Password', 'pw')
            await until(() => root.textContent!.includes('Home'), 'the config list')
            expect(root.textContent).not.toContain('Tabby Web service')
            expect(localStorage.getItem(CONFIG_STORAGE_KEY)).not.toMatch(/\bpw\b/)
        } finally {
            dispose()
        }
    })
})

describe('vault settings', () => {
    const secret = (host: string) => ({ type: 'ssh:password', key: { host }, value: host })

    // Menus follow the pointer, not just the click
    const press = (el: HTMLElement) => {
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
        el.click()
    }

    /** The page over a vault holding `a`, with the dialog for its new passphrase open; `unlock` answers the unlock dialogs */
    async function changePassphrase (unlock: () => string|null) {
        const injector = await boot()
        const vault = injector.get(VaultService)
        await vault.setEnabled(true, 'old')
        let answer!: (passphrase: string|null) => void
        let asked = false
        injector.get(ModalService).open = ((component: unknown) => {
            if (component === SetVaultPassphraseModal) {
                asked = true
                return { result: new Promise(resolve => { answer = resolve }) }
            }
            expect(component).toBe(UnlockVaultModal)
            const passphrase = unlock()
            return { result: Promise.resolve(passphrase && { passphrase, rememberFor: 5 }) }
        }) as any
        await vault.addSecret(secret('a'))
        const root = document.createElement('div')
        document.body.append(root)
        const dispose = render(() => <InjectorProvider value={injector}><VaultSettingsTab /></InjectorProvider>, root)
        await until(() => root.textContent!.includes('SSH password for'), 'the vault contents')
        const button = [...root.querySelectorAll('button')].find(b => b.textContent!.trim() === 'Options')!
        press(button)
        const item = await until(() => [...document.querySelectorAll<HTMLElement>('.tabby-dropdown-item')].find(x => x.textContent!.includes('Change the master passphrase')), 'the menu')
        press(item)
        await until(() => asked, 'the passphrase dialog')
        return { vault, answer, done: () => { dispose(); vault.forgetPassphrase(); injector.destroy() } }
    }

    it('keeps a secret saved while the new passphrase is typed', async () => {
        const { vault, answer, done } = await changePassphrase(() => 'old')
        await vault.addSecret(secret('b'))
        const before = vault.store
        answer('new')
        await until(() => vault.store !== before, 'the change')
        expect((await vault.load('new'))!.secrets.map(x => x.value)).toEqual(['a', 'b'])
        done()
    })

    it('leaves the vault as it was when the dialog is cancelled', async () => {
        const { vault, answer, done } = await changePassphrase(() => 'old')
        const before = vault.store
        answer(null)
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(vault.store).toBe(before)
        await vault.addSecret(secret('b'))
        expect((await vault.load('old'))!.secrets.map(x => x.value)).toEqual(['a', 'b'])
        done()
    })
})

describe('Electron import', () => {
    const seal = (v: unknown) => ({ sealed: JSON.stringify(v) }) as any
    const open = (stored: any) => JSON.parse(stored.sealed)

    async function bootWithElectron (electron: string, configYaml = 'enableWelcomeTab: false\nelectronImportOffered: false\n') {
        const injector = await boot(configYaml)
        injector.get(Backend).config.readElectron = async () => electron
        const vault = injector.get(VaultService)
        vault.encrypt = async v => seal(v)
        vault.decrypt = async stored => open(stored)
        vault.load = async () => vault.store ? open(vault.store) : null
        // The pretend vault needs no passphrase
        ;(vault as any).unlock = async () => null
        return { injector, vault, config: injector.get(ConfigService) }
    }

    const secret = (host: string) => ({ type: 'ssh:password', key: { host }, value: host })
    const hosts = (stored: any) => open(stored).secrets.map((s: any) => s.key.host).sort()

    /** An import of a terminal setting and a vault holding `old`, into a config whose vault holds `mine` */
    async function bootWithVaults (encrypted: boolean) {
        const oldVault = seal({ config: {}, secrets: [secret('old')] })
        const booted = await bootWithElectron(`version: 8\nterminal:\n  fontSize: 21\nvault: ${JSON.stringify(oldVault)}\n`)
        const { vault, config } = booted
        vault.store = seal({ config: {}, secrets: [secret('mine')] })
        config.store.vault = vault.store
        config.store.encrypted = encrypted
        await config.save()
        return booted
    }

    it('keeps a secret and a setting saved while the import dialog is open', async () => {
        const { injector, vault, config } = await bootWithVaults(false)
        injector.get(ModalService).open = (() => ({
            result: (async () => {
                await vault.addSecret(secret('new'))
                config.store.appearance.theme = 'light'
                await config.save()
                return { profiles: new Set(), sections: new Set(['terminal']) }
            })(),
        })) as any
        await importElectronConfig(injector)
        expect(config.store.terminal.fontSize).toBe(21)
        expect(config.store.appearance.theme).toBe('light')
        expect(hosts(vault.store)).toEqual(['mine', 'new'])
        expect(hosts(storedConfig().vault)).toEqual(['mine', 'new'])
    })

    it.each(['the secrets', 'the config'])('keeps a secret saved while the import writes %s', async step => {
        const { injector, vault, config } = await bootWithVaults(true)
        injector.get(ModalService).open = (() => ({ result: Promise.resolve({ profiles: new Set(), sections: new Set(['terminal', 'vault']) }) })) as any
        let added: Promise<void>|undefined
        const save = () => { added ??= vault.addSecret(secret('new')) }
        if (step === 'the secrets') {
            vault.encrypt = async v => {
                if (v.secrets.some((s: any) => s.key.host === 'old')) {
                    save()
                }
                return seal(v)
            }
        } else {
            const write = config.writeRaw.bind(config)
            config.writeRaw = async data => {
                save()
                return write(data)
            }
        }
        await importElectronConfig(injector)
        expect(added).toBeDefined()
        await added
        await config.save()
        expect(config.store.terminal.fontSize).toBe(21)
        expect(hosts(vault.store)).toEqual(['mine', 'new', 'old'])
        expect(hosts(storedConfig().vault)).toEqual(['mine', 'new', 'old'])
    })

    it('leaves the vault as it was when the imported secrets can\'t be saved', async () => {
        const { injector, vault, config } = await bootWithVaults(true)
        injector.get(ModalService).open = (() => ({ result: Promise.resolve({ profiles: new Set(), sections: new Set(['terminal', 'vault']) }) })) as any
        const errors: string[] = []
        injector.get(NotificationsService).error = (text: string) => { errors.push(text) }
        vault.encrypt = async v => v.secrets.some((s: any) => s.key.host === 'old') ? Promise.reject(new Error('failed')) : seal(v)
        await importElectronConfig(injector)
        expect(errors).toHaveLength(1)
        expect(config.store.terminal.fontSize).toBe(21)
        expect(hosts(vault.store)).toEqual(['mine'])
        await vault.addSecret(secret('new'))
        expect(hosts(config.store.vault)).toEqual(['mine', 'new'])
    })

    it('adds the imported vault\'s secrets to the vault of an encrypted config', async () => {
        const oldVault = seal({ config: {}, secrets: [{ type: 'ssh:password', key: { host: 'old' }, value: 'o' }, { type: 'ssh:password', key: { host: 'both' }, value: 'old' }] })
        const { injector, vault, config } = await bootWithElectron(`version: 8\nvault: ${JSON.stringify(oldVault)}\n`)
        vault.store = seal({ config: {}, secrets: [{ type: 'ssh:password', key: { host: 'both' }, value: 'new' }, { type: 'ssh:password', key: { host: 'mine' }, value: 'm' }] })
        config.store.vault = vault.store
        config.store.encrypted = true
        await config.save()
        let props: any = null
        injector.get(ModalService).open = ((_: unknown, p: any) => {
            props = p
            return { result: Promise.resolve({ profiles: new Set(), sections: new Set(['vault']) }) }
        }) as any
        const notices: string[] = []
        injector.get(NotificationsService).notice = (text: string) => { notices.push(text) }

        await importElectronConfig(injector)
        expect(props).toMatchObject({ hasVault: true, mergesVault: true })
        const secrets = open(config.store.vault).secrets.map((s: any) => `${s.key.host}=${s.value}`)
        expect(secrets).toEqual(['mine=m', 'old=o', 'both=old'])
        expect(notices).toContain('Imported from the Electron version of Tabby')
    })

    it('says so when the imported vault won\'t unlock', async () => {
        const locked = seal({ config: {}, secrets: [{ type: 'ssh:password', key: { host: 'old' }, value: 'o' }] })
        const { injector, vault, config } = await bootWithElectron(`version: 8\nvault: ${JSON.stringify(locked)}\n`)
        vault.store = seal({ config: {}, secrets: [] })
        config.store.vault = vault.store
        config.store.encrypted = true
        await config.save()
        vault.decrypt = async (stored: any) => stored.sealed === locked.sealed ? Promise.reject(new Error('Vault unlock cancelled')) : open(stored)
        injector.get(ModalService).open = (() => ({ result: Promise.resolve({ profiles: new Set(), sections: new Set(['vault']) }) })) as any
        const errors: string[] = []
        injector.get(NotificationsService).error = (text: string) => { errors.push(text) }
        await importElectronConfig(injector)
        expect(errors).toEqual(['Imported from the Electron version of Tabby, except the vault, which could not be unlocked'])
        expect(open(config.store.vault).secrets).toEqual([])
    })

    it('offers it once at startup even when the old vault stays locked', async () => {
        const { injector, vault, config } = await bootWithElectron(`version: 8\nencrypted: true\nvault: ${JSON.stringify(seal({}))}\n`)
        vault.decrypt = async () => { throw new Error('Vault unlock cancelled') }
        injector.get(NotificationsService).error = () => null
        await importElectronConfig(injector, true)
        expect(config.store.electronImportOffered).toBe(true)
    })
})
