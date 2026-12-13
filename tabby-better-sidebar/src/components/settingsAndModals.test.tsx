import { afterEach, describe, expect, it, vi } from 'vitest'
import { flush } from 'solid-js'
import { ConfigService, Injector, ModalHost, ModalService, ProfilesService } from 'tabby-core'
import { mount, Mounted, settle } from '../../../tabby-core/src/ui/test-utils'

vi.mock('../host', () => ({
    SSHTabComponent: class {},
    SFTPSession: class {},
    BaseTerminalTabComponent: class {},
    SettingsTabProvider: class { getComponentType (): any { return null } },
    PortForwardType: { Local: 'Local', Remote: 'Remote', Dynamic: 'Dynamic' },
    editProfileModalComponent: () => null,
}))

import { NoteModal } from './noteModal.component'
import { TagsModal } from './tagsModal.component'
import { PasteGroupModal } from './pasteGroupModal.component'
import { FolderTransferModal } from './folderTransferModal.component'
import { TunnelsModal } from './tunnelsModal.component'
import { SnippetsModal } from './snippetsModal.component'
import { IconPickerModal } from './iconPickerModal.component'
import { SidebarPlusSettingsTab, SidebarPlusSettingsTabComponent, settingsTabRequest } from './settingsTab.component'
import { SidebarPlusHostPanel } from './hostPanel.component'
import { electBetterPanelHost, SIDEBAR_PANEL_TOKEN } from '../betterPanel'
import { SidebarPlusSnippetsService } from '../snippets.service'
import { SidebarPlusEditorService } from '../editorLauncher.service'

function configStub (sidebarPlus: Record<string, any> = {}) {
    return { store: { sidebarPlus }, save: vi.fn(async () => undefined), changed$: { subscribe: () => ({ unsubscribe () {} }) } }
}

const snippetsStub = {
    library: [{ id: 's1', name: 'Restart', command: 'systemctl restart {{svc}}' }],
    chainForProfile: () => ['p1', 'g1'],
    groupChain: (id?: string) => id ? [id] : [],
    attachedSnippets: (id: string) => id === 'p1' ? [{ id: 's1', name: 'Restart', command: 'systemctl restart {{svc}}' }] : [],
    groupName: () => 'Group',
    isMuted: () => false,
    variableRows: () => [],
    missingFor: () => [],
    overrideOf: () => ({}),
    settingsOf: () => ({}),
    resolveSetting: () => false,
    resolveDelay: () => 0,
    attachmentCount: () => 1,
    parse: () => [{ name: 'svc', required: true }],
    attach: vi.fn(), detach: vi.fn(), toggleMuted: vi.fn(), writeVariable: vi.fn(),
    writeOverride: vi.fn(), writeSetting: vi.fn(),
}

const editorStub = { editorPath: '', canOpenWith: false, setEditorPath: vi.fn(), pickEditorPath: vi.fn() }

let mounted: Mounted|null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

function setup (config = configStub(), extra: any[] = []) {
    mounted = mount(() => <ModalHost />, [
        { provide: ConfigService, useValue: config },
        { provide: SidebarPlusSnippetsService, useValue: snippetsStub },
        { provide: SidebarPlusEditorService, useValue: editorStub },
        { provide: ProfilesService, useValue: { writeProfile: vi.fn(async () => undefined), writeProfileGroup: vi.fn(async () => undefined) } },
        ...extra,
    ])
    return { modals: mounted.injector.get(ModalService), injector: mounted.injector, config }
}

const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!

function typeInto (el: HTMLInputElement|HTMLTextAreaElement, value: string) {
    el.value = value
    el.dispatchEvent(new InputEvent('input', { bubbles: true }))
    flush()
}

describe('sidebar modals', () => {
    it('NoteModal closes with the edited text and dismisses on Cancel', async () => {
        const { modals } = setup()
        const ref = modals.open(NoteModal, { targetName: 'web', text: 'old' })
        await settle()
        expect(document.querySelector('.modal-title')!.textContent).toContain('web')
        typeInto(document.querySelector('textarea')!, 'new note')
        button('Save').click()
        await expect(ref.result).resolves.toBe('new note')

        const ref2 = modals.open(NoteModal, { targetName: 'x', text: '' })
        await settle()
        button('Cancel').click()
        await expect(ref2.result).rejects.toBeUndefined()
    })

    it('TagsModal saves with Ctrl+Enter', async () => {
        const { modals } = setup()
        const ref = modals.open(TagsModal, { targetName: 'web', text: 'prod' })
        await settle()
        const field = document.querySelector('textarea')!
        typeInto(field, 'prod, web')
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
        await expect(ref.result).resolves.toBe('prod, web')
    })

    it('PasteGroupModal closes with suffix or merge and escapes the name', async () => {
        const { modals } = setup()
        const ref = modals.open(PasteGroupModal, { groupName: '<b>x</b>', folders: 2, profiles: 3, suffixedName: 'x (2)', purged: '' })
        await settle()
        expect(document.querySelector('.paste-group-modal p')!.innerHTML).toContain('&lt;b&gt;x&lt;/b&gt;')
        button('Merge into the existing folder').click()
        await expect(ref.result).resolves.toBe('merge')

        const ref2 = modals.open(PasteGroupModal, { groupName: 'a' })
        await settle()
        button('Paste alongside').click()
        await expect(ref2.result).resolves.toBe('suffix')
    })

    it('FolderTransferModal confirms only a chosen destination', async () => {
        const { modals } = setup()
        const destinations = [{ id: null, value: 'root', label: 'Root' }, { id: 'g2', value: 'g2', label: 'Other' }]
        const ref = modals.open(FolderTransferModal, { action: 'copy', sourceName: 'Prod', destinations, selectedDestination: '' })
        await settle()
        expect(button('Confirm copy').disabled).toBe(true)
        const select = document.querySelector('select')!
        select.value = 'g2'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        flush()
        expect(button('Confirm copy').disabled).toBe(false)
        button('Confirm copy').click()
        await expect(ref.result).resolves.toEqual(destinations[1])
    })

    it('TunnelsModal adds a tunnel to the profile and withholds deleting a live one', async () => {
        const { modals, injector } = setup()
        const profile: any = { id: 'p', name: 'srv', options: { forwardedPorts: [{ type: 'Local', host: '127.0.0.1', port: 1, targetAddress: 'h', targetPort: 2 }] } }
        modals.open(TunnelsModal, { profile, isLive: () => true, hasLiveSession: () => false })
        await settle()
        expect(document.querySelectorAll('.tunnel-row').length).toBe(1)
        expect(document.querySelector('.tunnel-row .action.disabled')).toBeTruthy()
        const [port, , targetPort] = [...document.querySelectorAll<HTMLInputElement>('.tunnels-modal input')]
        typeInto(port, '8080')
        typeInto(targetPort, '80')
        button('Add the tunnel').click()
        await settle(5)
        expect(profile.options.forwardedPorts).toHaveLength(2)
        expect(profile.options.forwardedPorts[1]).toMatchObject({ type: 'Local', port: 8080, targetAddress: 'localhost', targetPort: 80 })
        expect(injector.get(ProfilesService).writeProfile).toHaveBeenCalledWith(profile)
        expect(document.querySelectorAll('.tunnel-row').length).toBe(2)
    })

    it('SnippetsModal closes with run and library actions', async () => {
        const { modals } = setup()
        const ref = modals.open(SnippetsModal, { profile: { id: 'p1', name: 'web' } as any })
        await settle()
        ;(document.querySelector('.snippet-line-main.runnable') as HTMLElement).click()
        await expect(ref.result).resolves.toEqual({ action: 'run', snippet: snippetsStub.library[0] })

        const ref2 = modals.open(SnippetsModal, { group: { id: 'g1', name: 'Group' } as any })
        await settle()
        expect(document.querySelector('.snippet-line-main.runnable')).toBeNull()
        button('Manage the library').click()
        await expect(ref2.result).resolves.toEqual({ action: 'library' })
    })

    it('IconPickerModal applies a favorite icon to the profile and closes', async () => {
        const { modals, injector, config } = setup(configStub({ favoriteIcons: ['nf nf-fa-star'] }))
        const profile: any = { id: 'p', name: 'srv' }
        const ref = modals.open(IconPickerModal, { profile })
        await settle()
        ;(document.querySelector('.icon-picker-item') as HTMLElement).click()
        await expect(ref.result).resolves.toBeUndefined()
        expect(profile.icon).toBe('nf nf-fa-star')
        expect(injector.get(ProfilesService).writeProfile).toHaveBeenCalled()
        expect(config.store.sidebarPlus.recentIcons).toEqual(['nf nf-fa-star'])
    })
})

describe('settings page', () => {
    it('renders, switches a block into config.store, and honours requestedSection', async () => {
        const config = configStub({ showNotes: true })
        setup(config)
        settingsTabRequest.section = 'features'
        mounted!.dispose()
        mounted = mount(() => <SidebarPlusSettingsTab />, [
            { provide: ConfigService, useValue: config },
            { provide: SidebarPlusSnippetsService, useValue: snippetsStub },
            { provide: SidebarPlusEditorService, useValue: editorStub },
        ])
        await settle()
        expect(SidebarPlusSettingsTabComponent.requestedSection).toBeNull()
        const root = mounted.container
        expect(root.querySelector('.content-box.sidebar-plus-wide-page .sidebar-plus-settings')).toBeTruthy()
        expect(root.querySelector('.nav-link.active')!.textContent).toBe('Features')

        const notesCard = [...root.querySelectorAll('.feature-card')].find(c => c.textContent?.includes('A free-form memo') || c.querySelector('.title')?.textContent?.startsWith('Notes'))!
        expect(notesCard.classList.contains('off')).toBe(false)
        const toggle = notesCard.querySelector<HTMLInputElement>('input[type=checkbox]')!
        expect(toggle.checked).toBe(true)
        toggle.checked = false
        toggle.dispatchEvent(new Event('change', { bubbles: true }))
        await settle()
        expect(config.store.sidebarPlus.showNotes).toBe(false)
        expect(config.save).toHaveBeenCalled()
        expect(notesCard.classList.contains('off')).toBe(true)

        // General page
        ;(root.querySelector('.nav-link') as HTMLElement).click()
        await settle()
        expect(root.textContent).toContain('Show the sidebar')
    })
})

describe('Better Tabby panel', () => {
    it('elects the lowest weight as host and renders one tab per contribution', async () => {
        const Mine = () => <div class='mine-page'>sidebar page</div>
        const Vault = () => <div class='vault-page'>vault page</div>
        const providers = [
            { provide: SIDEBAR_PANEL_TOKEN, useValue: { id: 'sidebar', title: 'Better Sidebar', hostWeight: 10, componentType: Mine } },
            { provide: 'BetterPanelContribution:vault', useValue: { id: 'vault', title: 'Better Vault', hostWeight: 20, componentType: Vault, openRequested: true } },
        ]
        const injector = Injector.create({ providers })
        const election = electBetterPanelHost(injector)
        expect(election.isHost).toBe(true)
        expect(election.unified).toBe(true)
        expect(election.settingsTabId).toBe('better-tabby')
        expect(election.present.map(p => p.id)).toEqual(['sidebar', 'vault'])

        const alone = electBetterPanelHost(Injector.create({ providers: [providers[0]] }))
        expect(alone).toMatchObject({ isHost: true, unified: false, settingsTabId: 'better-sidebar' })

        const lower = electBetterPanelHost(Injector.create({ providers: [providers[0], { provide: 'BetterPanelContribution:vault', useValue: { ...providers[1].useValue, hostWeight: 1 } }] }))
        expect(lower.isHost).toBe(false)

        mounted = mount(() => <SidebarPlusHostPanel />, [], injector)
        await settle()
        // The vault asked to be opened first
        expect(mounted.container.querySelector('.vault-page')).toBeTruthy()
        expect(mounted.container.querySelector('.mine-page')).toBeNull()
        ;(mounted.container.querySelector('.nav-link') as HTMLElement).click()
        await settle()
        expect(mounted.container.querySelector('.sidebar-plus-host-page.wide .mine-page')).toBeTruthy()
    })
})
