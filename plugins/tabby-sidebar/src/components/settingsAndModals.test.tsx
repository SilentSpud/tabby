import { afterEach, describe, expect, it, vi } from 'vitest'
import { flush } from 'solid-js'
import { ConfigService, ModalHost, ModalService, ProfilesService } from 'tabby-core'
import { mount, Mounted, settle } from '../../../tabby-core/src/ui/test-utils'

vi.mock('../host', () => ({
    SSHTabComponent: class {},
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
import { SidebarPlusSettingsTabProvider } from '../settings'
import { SidebarPlusSnippetsService } from '../snippets.service'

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
        { provide: ProfilesService, useValue: { writeProfile: vi.fn(async () => undefined), writeProfileGroup: vi.fn(async () => undefined) } },
        ...extra,
    ])
    return { modals: mounted.injector.get(ModalService), injector: mounted.injector, config }
}

/** Kobalte's tab triggers select on pointerdown, not on click */
function click (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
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
        expect(document.querySelector('.tabby-modal-title')!.textContent).toContain('web')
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
        const [port, , targetPort] = [...document.querySelectorAll<HTMLInputElement>('.tunnels-modal input:not([type=hidden])')]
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
        settingsTabRequest.section = 'profiles'
        mounted!.dispose()
        mounted = mount(() => <SidebarPlusSettingsTab />, [
            { provide: ConfigService, useValue: config },
            { provide: SidebarPlusSnippetsService, useValue: snippetsStub },
        ])
        await settle()
        expect(SidebarPlusSettingsTabComponent.requestedSection).toBeNull()
        const root = mounted.container
        expect(root.querySelector('.content-box.sidebar-plus-wide-page .sidebar-plus-settings')).toBeTruthy()
        expect(root.querySelector('.tabby-nav-link[data-selected]')!.textContent).toBe('Profile list')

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

        const builtinCard = [...root.querySelectorAll('.feature-card')].find(c => c.querySelector('.title')?.textContent?.startsWith('Hide the Built-in folder'))!
        const builtinToggle = builtinCard.querySelector<HTMLInputElement>('input[type=checkbox]')!
        builtinToggle.checked = true
        builtinToggle.dispatchEvent(new Event('change', { bubbles: true }))
        await settle()
        expect(config.store.sidebarPlus.hideBuiltinFolder).toBe(true)

        // General page
        click(root.querySelector('.tabby-nav-link')!)
        await settle()
        expect(root.textContent).toContain('Show the sidebar')

        // The snippets switch sits on its own page
        click([...root.querySelectorAll('.tabby-nav-link')].find(l => l.textContent === 'Snippets')!)
        await settle()
        expect(root.querySelector('.feature-card .title')!.textContent).toContain('Snippets')
    })
})

describe('settings tab provider', () => {
    it('is the plain Sidebar tab', () => {
        const provider = new SidebarPlusSettingsTabProvider()
        expect(provider).toMatchObject({ id: 'sidebar', title: 'Sidebar' })
        expect(provider.getComponentType()).toBe(SidebarPlusSettingsTab)
    })
})
