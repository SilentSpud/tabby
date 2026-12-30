import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flush } from 'solid-js'
import { Subject } from 'rxjs'
import {
    AppChromeService, AppService, ConfigService, HostAppService, HostWindowService, HotkeysService, ModalHost,
    NotificationsService, PlatformService, ProfileProvider, ProfilesService, TabsService,
} from 'tabby-core'
import { mount, Mounted, settle } from '../../../tabby-core/src/ui/test-utils'

vi.mock('../host', () => ({
    SSHTabComponent: class {},
    BaseTerminalTabComponent: class {},
    SettingsTabProvider: class { getComponentType (): any { return null } },
    PortForwardType: { Local: 'Local', Remote: 'Remote', Dynamic: 'Dynamic' },
    editProfileModalComponent: () => null,
    SSHTunnelSessionsService: class {},
}))

import { SidebarTreeView } from './sidebarTree.view'
import { SidebarPlusTreeComponent } from './sidebarTree.component'
import { SidebarPlusMountService } from '../mount.service'
import { SSHTunnelSessionsService } from '../host'
import { SidebarPlusVisibilityService } from '../visibility.service'
import { SidebarPlusCommandProvider } from '../commands'

/** Seeded tree: Prod (web-1, db-1) → Nested (deep-1); Staging (stage-1). */
function seedGroups (): any[] {
    return [
        {
            id: 'g-prod', name: 'Prod', editable: true,
            profiles: [
                { id: 'p-web', name: 'web-1', type: 'local', options: {}, weight: 0 },
                { id: 'p-db', name: 'db-1', type: 'local', options: {}, weight: 1 },
            ],
        },
        {
            id: 'g-nested', name: 'Nested', editable: true, parentGroupId: 'g-prod',
            profiles: [{ id: 'p-deep', name: 'deep-1', type: 'local', options: {}, weight: 0 }],
        },
        {
            id: 'g-stage', name: 'Staging', editable: true,
            profiles: [{ id: 'p-stage', name: 'stage-1', type: 'local', options: {}, weight: 0 }],
        },
    ]
}

function configStub (sidebarPlus: Record<string, any> = {}) {
    const changed$ = new Subject<void>()
    return {
        store: {
            sidebarPlus: { ...sidebarPlus },
            appearance: { frame: 'thin', tabsLocation: 'top' },
            terminal: { showBuiltinProfiles: false },
            profileBlacklist: [],
            profiles: [],
            groups: [],
            hotkeys: {},
        },
        changed$,
        ready$: new Subject<void>(),
        save: vi.fn(async () => undefined),
    }
}

function profilesStub () {
    return {
        getProfileGroups: vi.fn(async () => structuredClone(seedGroups())),
        getProfiles: vi.fn(async () => seedGroups().flatMap(g => g.profiles)),
        buildGroupTree: ProfilesService.prototype.buildGroupTree,
        launchProfile: vi.fn(async () => null),
        openNewTabForProfile: vi.fn(async () => null),
        writeProfile: vi.fn(async () => undefined),
        writeProfileGroup: vi.fn(async () => undefined),
        getProviderForProfile: () => null,
        providerForProfile: () => null,
        getDescription: () => '',
        isQuickConnectProfile: () => false,
        quickConnected$: new Subject(),
    }
}

function appStub () {
    return {
        tabs: [],
        activeTab: null,
        ready$: new Subject<void>(),
        tabsChanged$: new Subject<void>(),
        tabOpened$: new Subject<any>(),
        tabClosed$: new Subject<any>(),
        tabRemoved$: new Subject<any>(),
        activeTabChange$: new Subject<any>(),
    }
}

let mounted: Mounted|null = null

/** One connected tunnels-only connection on p-web, with a local forward and a SOCKS proxy */
function tunnelSessionsStub () {
    const profile = { id: 'p-web', name: 'web-1', type: 'ssh', options: { proxyOnly: true } }
    const forwardedPorts = [
        { type: 'Local', host: '127.0.0.1', port: 8080, targetAddress: 'localhost', targetPort: 80, description: '' },
        { type: 'Dynamic', host: '127.0.0.1', port: 1080, targetAddress: '', targetPort: 0, description: 'Proxy' },
    ]
    const sessions = [{ profile, state: 'connected', ssh: { forwardedPorts }, connectedAt: 0 }]
    return {
        sessions,
        changed$: new Subject<void>(),
        forProfile: (id: string) => sessions.find(x => x.profile.id === id) ?? null,
        stop: vi.fn(async () => undefined),
    }
}

function setup (config = configStub(), profiles = profilesStub(), tunnelSessions: any = null) {
    const app = appStub()
    let ctrl!: SidebarPlusTreeComponent
    mounted = mount(() => <>
        <ModalHost />
        <SidebarTreeView api={c => { ctrl = c }} />
    </>, [
        { provide: ConfigService, useValue: config },
        { provide: ProfilesService, useValue: profiles },
        { provide: AppService, useValue: app },
        { provide: HotkeysService, useValue: { hotkey$: new Subject<string>(), unfilteredHotkey$: new Subject<string>(), getHotkeyDescriptions: async () => [] } },
        { provide: PlatformService, useValue: { fileTransferStarted$: new Subject<any>(), supportsWindowControls: false, openExternal: vi.fn(), setClipboard: vi.fn(), readClipboard: () => '', popupContextMenu: vi.fn() } },
        { provide: HostAppService, useValue: { platform: 'Linux' } },
        { provide: HostWindowService, useValue: { isFullscreen: false } },
        { provide: TabsService, useValue: { create: vi.fn() } },
        { provide: NotificationsService, useValue: { info: vi.fn(), error: vi.fn(), notice: vi.fn() } },
        { provide: ProfileProvider, useValue: { id: 'local', name: 'Local', getDescription: () => '' }, multi: true },
        ...tunnelSessions ? [{ provide: SSHTunnelSessionsService, useValue: tunnelSessions }] : [],
    ])
    return { config, profiles, app, ctrl: () => ctrl }
}

async function ready (): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await settle(5)
    }
}

const rowNames = () => [...document.querySelectorAll('[data-profile-row] .item-name')].map(e => e.textContent?.trim())
const groupRow = (id: string) => document.querySelector<HTMLElement>(`[data-group-id="${id}"]`)
const profileRow = (id: string) => document.querySelector<HTMLElement>(`[data-profile-row][data-profile-id="${id}"]`)
// Collapsed folders stay mounted, hidden, so they remain drop targets
const shown = (el: HTMLElement|null) => !!el && !el.closest('[hidden]')

beforeEach(() => {
    window.localStorage.clear()
})

afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

describe('sidebar tree view', () => {
    it('renders the seeded groups and profiles, nested group included', async () => {
        setup()
        await ready()
        expect(groupRow('g-prod')?.textContent).toContain('Prod')
        expect(groupRow('g-stage')?.textContent).toContain('Staging')
        expect(groupRow('g-nested')?.textContent).toContain('Nested')
        // Nested inside Prod's children list
        expect(document.querySelector('#groups-g-prod [data-group-id="g-nested"]')).toBeTruthy()
        expect(rowNames()).toEqual(expect.arrayContaining(['web-1', 'db-1', 'deep-1', 'stage-1']))
    })

    it('typing in the filter narrows the rows, clearing restores the tree', async () => {
        setup()
        await ready()
        const input = document.querySelector<HTMLInputElement>('input.sidebar-plus-filter')!
        expect(input).toBeTruthy()
        input.value = 'stage'
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await ready()
        expect(rowNames()).toContain('stage-1')
        expect(rowNames()).not.toContain('web-1')
        expect(rowNames()).not.toContain('deep-1')

        input.value = ''
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await ready()
        expect(rowNames()).toEqual(expect.arrayContaining(['web-1', 'db-1', 'deep-1', 'stage-1']))
    })

    it('rebuilds on a save only when the profiles changed, keeping the unchanged rows', async () => {
        const { config, profiles } = setup()
        await ready()
        expect(profiles.getProfileGroups).toHaveBeenCalledTimes(1)
        config.changed$.next()
        await ready()
        expect(profiles.getProfileGroups).toHaveBeenCalledTimes(1)

        const web = profileRow('p-web')
        const stage = groupRow('g-stage')
        const renamed = seedGroups()
        renamed[0].profiles[1].name = 'db-2'
        profiles.getProfileGroups.mockImplementation(async () => structuredClone(renamed))
        config.store.profiles = [{ id: 'p-db', name: 'db-2' }] as any
        config.changed$.next()
        await ready()
        expect(profiles.getProfileGroups).toHaveBeenCalledTimes(2)
        expect(rowNames()).toContain('db-2')
        expect(profileRow('p-web')).toBe(web)
        expect(groupRow('g-stage')).toBe(stage)
    })

    it('collapsing a group hides its profiles and survives a remount', async () => {
        setup()
        await ready()
        expect(shown(profileRow('p-web'))).toBe(true)
        groupRow('g-prod')!.click()
        await ready()
        expect(shown(profileRow('p-web'))).toBe(false)
        // Children folders fold with it
        expect(shown(groupRow('g-nested'))).toBe(false)
        expect(shown(profileRow('p-stage'))).toBe(true)
        expect(JSON.parse(window.localStorage.sidebarPlusGroupCollapsed)).toMatchObject({ 'g-prod': true })

        mounted!.dispose()
        mounted = null
        document.body.innerHTML = ''
        setup()
        await ready()
        expect(shown(groupRow('g-prod'))).toBe(true)
        expect(shown(profileRow('p-web'))).toBe(false)
        expect(shown(profileRow('p-stage'))).toBe(true)

        groupRow('g-prod')!.click()
        await ready()
        expect(shown(profileRow('p-web'))).toBe(true)
        expect(JSON.parse(window.localStorage.sidebarPlusGroupCollapsed)).toMatchObject({ 'g-prod': false })
    })

    it('double-clicking a profile launches it, a click only selects it', async () => {
        const { profiles, ctrl } = setup()
        await ready()
        const row = profileRow('p-db')!
        row.click()
        await ready()
        expect(profiles.launchProfile).not.toHaveBeenCalled()
        expect(ctrl().selection.ids().has('p-db')).toBe(true)
        expect(profileRow('p-db')!.classList.contains('selected')).toBe(true)

        profileRow('p-db')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await ready()
        expect(profiles.launchProfile).toHaveBeenCalledTimes(1)
        expect((profiles.launchProfile.mock.calls[0] as any[])[0]).toMatchObject({ id: 'p-db', name: 'db-1' })
    })

    it('double-clicking a profile with open tabs cycles through them; Alt or the setting launches another', async () => {
        const { profiles, app } = setup()
        const first = { profile: { id: 'p-db' } }
        const second = { profile: { id: 'p-db' } }
        const a = app as any
        a.tabs = [{ profile: { id: 'p-web' } }, first, second]
        a.selectTab = vi.fn((tab: any) => { a.activeTab = tab })
        await ready()
        const dblclick = (init: MouseEventInit = {}) => profileRow('p-db')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, ...init }))

        dblclick()
        await ready()
        expect(a.selectTab).toHaveBeenLastCalledWith(first)
        dblclick()
        await ready()
        expect(a.selectTab).toHaveBeenLastCalledWith(second)
        expect(profiles.launchProfile).not.toHaveBeenCalled()

        dblclick({ altKey: true })
        await ready()
        expect(profiles.launchProfile).toHaveBeenCalledTimes(1)

        profileRow('p-stage')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await ready()
        expect(profiles.launchProfile).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p-stage' }))
    })

    it('launches again on a double click when focusing open tabs is off', async () => {
        const { profiles, app } = setup(configStub({ focusOpenTab: false }))
        const a = app as any
        a.tabs = [{ profile: { id: 'p-db' } }]
        a.selectTab = vi.fn()
        await ready()
        profileRow('p-db')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await ready()
        expect(a.selectTab).not.toHaveBeenCalled()
        expect(profiles.launchProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-db' }))
    })

    it('the play action launches the profile too', async () => {
        const { profiles } = setup()
        await ready()
        const play = profileRow('p-web')!.querySelector<HTMLElement>('.actions .action .nf-fa-play')!.parentElement!
        play.click()
        await ready()
        expect(profiles.launchProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-web' }))
    })

    it('lists a quick connect under recently launched and reopens it as it connected', async () => {
        const { profiles } = setup()
        await ready()
        const quick = { name: 'deploy@box:2222', type: 'ssh', options: { host: 'box', user: 'deploy', port: 2222, password: 'hunter2' } }
        profiles.quickConnected$.next(quick)
        profiles.quickConnected$.next(structuredClone(quick))
        await ready()
        const rows = [...document.querySelectorAll<HTMLElement>('.recent-profile')]
        expect(rows.map(x => x.title)).toEqual(['deploy@box:2222'])
        expect(window.localStorage.sidebarPlusRecentProfiles).not.toContain('hunter2')

        rows[0].click()
        await ready()
        expect(profiles.launchProfile).toHaveBeenCalledWith(expect.objectContaining({ options: { host: 'box', user: 'deploy', port: 2222 } }))
    })
})

/** Kobalte menu items select on pointerup */
function click (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }))
const menu = () => document.querySelector<HTMLElement>('.tabby-context-menu')
const menuItem = (text: string) => [...document.querySelectorAll<HTMLElement>('.tabby-context-menu-item')].find(x => x.textContent?.trim() === text)

describe('collapsing', () => {
    it('collapses to a strip that expands it again, and remembers it', async () => {
        setup()
        await ready()
        const host = () => document.querySelector<HTMLElement>('.sidebar-plus-tree-host')!
        const rail = () => document.querySelector<HTMLElement>('.sidebar-plus-rail')
        expect(rail()).toBeNull()
        document.querySelector<HTMLButtonElement>('.sidebar-plus-collapse')!.click()
        await ready()
        expect(host().hidden).toBe(true)
        expect(rail()).toBeTruthy()
        expect(window.localStorage.sidebarPlusMode).toBe('collapsed')
        document.querySelector<HTMLButtonElement>('.sidebar-plus-rail-expand')!.click()
        await ready()
        expect(host().hidden).toBe(false)
        expect(rail()).toBeNull()
    })

    it('lists the profiles on the strip, launches one on a click and shows the tree while hovered', async () => {
        const { profiles, ctrl } = setup()
        await ready()
        ctrl().layout.setMode('collapsed')
        await ready()
        const host = () => document.querySelector<HTMLElement>('.sidebar-plus-tree-host')!
        const rail = document.querySelector<HTMLElement>('.sidebar-plus-rail')!
        const icon = rail.querySelector<HTMLButtonElement>('.sidebar-plus-rail-profile[data-profile-id="p-db"]')!
        expect(icon.title).toBe('db-1')
        icon.click()
        await ready()
        expect((profiles.launchProfile.mock.calls[0] as any[])[0]).toMatchObject({ id: 'p-db' })

        const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
        rail.dispatchEvent(new MouseEvent('mouseenter'))
        await wait(200)
        await ready()
        expect(host().hidden).toBe(false)
        expect(host().classList.contains('sidebar-plus-peek')).toBe(true)
        // Moving from the strip onto the tree keeps it
        rail.dispatchEvent(new MouseEvent('mouseleave'))
        host().dispatchEvent(new MouseEvent('mouseenter'))
        await wait(400)
        await ready()
        expect(host().hidden).toBe(false)
        host().dispatchEvent(new MouseEvent('mouseleave'))
        await wait(400)
        await ready()
        expect(host().hidden).toBe(true)
        expect(window.localStorage.sidebarPlusMode).toBe('collapsed')
    })

    it('hides entirely from the strip, and the hotkey brings it back', async () => {
        const { ctrl } = setup()
        await ready()
        const host = () => document.querySelector<HTMLElement>('.sidebar-plus-tree-host')!
        ctrl().layout.setMode('collapsed')
        await ready()
        document.querySelector<HTMLButtonElement>('.sidebar-plus-rail-hide')!.click()
        await ready()
        expect(host().hidden).toBe(true)
        expect(document.querySelector('.sidebar-plus-rail')).toBeNull()
        expect(window.localStorage.sidebarPlusMode).toBe('hidden')
        const hotkeys = mounted!.injector.get(HotkeysService) as any
        hotkeys.hotkey$.next('sidebar-plus-toggle-sidebar')
        await ready()
        expect(host().hidden).toBe(false)
        hotkeys.hotkey$.next('sidebar-plus-collapse-sidebar')
        await ready()
        expect(document.querySelector('.sidebar-plus-rail')).toBeTruthy()
    })

    it('follows the command palette, each entry doing what its label says', async () => {
        const { config } = setup()
        await ready()
        const host = () => document.querySelector<HTMLElement>('.sidebar-plus-tree-host')!
        const rail = () => document.querySelector('.sidebar-plus-rail')
        const visibility = mounted!.injector.get(SidebarPlusVisibilityService)
        const palette = new SidebarPlusCommandProvider(visibility, config as any, { instant: (s: string) => s } as any)
        const run = async (id: string) => {
            const command = (await palette.provide()).find(c => c.id === id)!
            await command.run!()
            await ready()
            return command.label
        }
        expect(await run('sidebar-plus:collapse')).toBe('Collapse the sidebar')
        expect(host().hidden).toBe(true)
        expect(rail()).toBeTruthy()
        // Collapsed: hiding hides rather than toggling back to shown
        expect(await run('sidebar-plus:toggle')).toBe('Hide the sidebar')
        expect(visibility.mode).toBe('hidden')
        expect(rail()).toBeNull()
        expect(await run('sidebar-plus:toggle')).toBe('Show the sidebar')
        expect(host().hidden).toBe(false)
    })
})

describe('live status poll', () => {
    it('leaves the sidebar alone on a tick that finds nothing new', async () => {
        const { ctrl } = setup()
        await ready()
        const statuses = ctrl().sessions.profileStatuses.peek()
        const changes: MutationRecord[] = []
        const observer = new MutationObserver(records => changes.push(...records))
        observer.observe(document.querySelector('.sidebar-plus-tree-host')!, { subtree: true, childList: true, attributes: true, characterData: true })
        // Past the first 2s tick
        await settle(2100)
        observer.disconnect()
        expect(changes).toEqual([])
        expect(ctrl().sessions.profileStatuses.peek()).toBe(statuses)
    })
})

describe('context menus', () => {
    it('a folder menu lists its actions under a header, its submenus open', async () => {
        setup()
        await ready()
        rightClick(groupRow('g-prod')!)
        await ready()
        expect(menu()?.querySelector('.tabby-context-menu-label')?.textContent).toBe('Prod')
        const items = [...menu()!.querySelectorAll('[role=menuitem]')].map(x => x.textContent?.trim())
        expect(items).toEqual(['Launch all sessions', 'New folder...', 'New profile...', 'Manage', 'More', 'Delete'])

        click(menuItem('Manage')!)
        await ready()
        expect(menuItem('Rename...')).toBeTruthy()
        expect(menuItem('Move folder...')).toBeTruthy()
        expect(menuItem('Add to favorites')).toBeTruthy()
    })

    it('an item opening a form popup leaves it open after the menu closes', async () => {
        const { ctrl } = setup()
        await ready()
        rightClick(profileRow('p-web')!)
        await ready()
        click(menuItem('Manage')!)
        await ready()
        click(menuItem('Rename...')!)
        await ready()
        expect(menu()).toBeNull()
        expect(ctrl().menu.is('rename')).toBe(true)
        expect(ctrl().menu.profile()?.id).toBe('p-web')
        expect(document.querySelector<HTMLInputElement>('.sidebar-plus-popup input')?.value).toBe('web-1')
    })

    it('offers no change to a read-only profile, only to its copy', async () => {
        const profiles: any = profilesStub()
        const groups = profiles.getProfileGroups
        profiles.getProfileGroups = vi.fn(async (...args: any[]) => [
            ...await groups(...args),
            { id: 'shared', name: 'Shared', editable: false, profiles: [{ id: 'shared:1', name: 'Bastion', type: 'ssh', group: 'Shared', isBuiltin: true, options: {} }] },
        ])
        setup(configStub(), profiles)
        await ready()
        rightClick(profileRow('shared:1')!)
        await ready()
        expect(menuItem('Duplicate')).toBeTruthy()
        expect(menuItem('Edit...')).toBeFalsy()
        expect(menuItem('Delete')).toBeFalsy()
        click(menuItem('Manage')!)
        await ready()
        expect(menuItem('Add to favorites')).toBeTruthy()
        expect(menuItem('Rename...')).toBeFalsy()
    })

    it('deleting a profile asks first, in a dialog', async () => {
        const profiles: any = profilesStub()
        profiles.deleteProfile = vi.fn(async () => undefined)
        const { ctrl } = setup(configStub(), profiles)
        await ready()
        rightClick(profileRow('p-db')!)
        await ready()
        click(menuItem('Delete')!)
        await ready()
        const dialog = document.querySelector<HTMLElement>('.tabby-alert-dialog')!
        expect(dialog.textContent).toContain('Delete "db-1"?')
        expect(profiles.deleteProfile).not.toHaveBeenCalled()

        const confirm = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Delete')!
        confirm.click()
        await ready()
        expect(profiles.deleteProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-db' }))
        expect(ctrl().menu.is('confirmDeleteProfile')).toBe(false)
    })

    it('the workspace switcher selects a workspace and manages one through a submenu', async () => {
        const config = configStub({
            showWorkspaces: true,
            workspaceSelectorMode: 'dropdown',
            workspaces: [{ id: 'ws-a', name: 'Alpha' }, { id: 'ws-b', name: 'Beta' }],
        })
        const { ctrl } = setup(config)
        await ready()
        const bar = document.querySelector<HTMLElement>('.workspace-bar-compact')!
        click(bar)
        await ready()
        const item = (text: string) => [...document.querySelectorAll<HTMLElement>('.workspace-switcher-menu [role=menuitem]')].find(x => x.textContent?.trim() === text)
        click(item('Beta')!)
        await ready()
        expect(ctrl().workspaces.activeId()).toBe('ws-b')
        expect(document.querySelector('.workspace-switcher-menu')).toBeNull()

        click(bar)
        await ready()
        click(menuItem('Manage')!)
        await ready()
        click(menuItem('Alpha')!)
        await ready()
        click(menuItem('Rename...')!)
        await ready()
        expect(ctrl().menu.is('renameWorkspace')).toBe(true)
        expect(ctrl().menu.workspace()?.id).toBe('ws-a')
        expect(document.querySelector<HTMLInputElement>('.sidebar-plus-popup input')?.value).toBe('Alpha')
    })

    it('runs the selected action and closes', async () => {
        const { profiles, ctrl } = setup()
        await ready()
        rightClick(profileRow('p-db')!)
        await ready()
        click(menuItem('Launch the session')!)
        await ready()
        expect(profiles.launchProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-db' }))
        expect(menu()).toBeNull()
        expect(ctrl().menu.profile()).toBeNull()
    })

    it('the empty space menu offers creation, Escape closes it', async () => {
        const { ctrl } = setup()
        await ready()
        rightClick(document.querySelector('.sidebar-plus-tree')!)
        await ready()
        expect(menuItem('New folder...')).toBeTruthy()
        expect(menuItem('Paste the folder')).toBeTruthy()
        expect(menuItem('Collapse all')).toBeTruthy()

        menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await ready()
        expect(menu()).toBeNull()
        expect(ctrl().menu.root()).toBe(false)
    })
})

describe('tunnels-only connections', () => {
    it('lists the connection in Active sessions and its forwards in Active tunnels', async () => {
        const tunnelSessions = tunnelSessionsStub()
        const { ctrl } = setup(configStub(), profilesStub(), tunnelSessions)
        await ready()
        const session = document.querySelector<HTMLElement>('.tunnels-only-session')!
        expect(session.querySelector('.item-name')?.textContent).toBe('web-1')
        expect(session.querySelector('.session-uptime')?.textContent).toBe('2')
        expect(ctrl().sessions.statusOf({ id: 'p-web' } as any)).toBe('connected')
        expect(ctrl().sessions.tunnelCount({ id: 'p-web' } as any)).toBe(2)

        const tunnels = [...document.querySelectorAll<HTMLElement>('.active-tunnel')]
        expect(tunnels.map(x => x.querySelector('.item-name')?.textContent)).toEqual(['L 127.0.0.1:8080 → localhost:80', 'Proxy'])
        expect(tunnels.every(x => x.querySelector('.tunnel-session')?.textContent === 'web-1')).toBe(true)
        // No tab to go to: the row offers the profile's tunnels instead
        expect(tunnels[0].querySelector('.nf-fa-terminal')).toBeNull()
        expect(tunnels[0].querySelector('.nf-fa-pen')).toBeTruthy()
        expect(tunnels[0].querySelector('.nf-fa-arrow_up_right_from_square')).toBeTruthy()
        expect(tunnels[1].querySelector('.nf-fa-arrow_up_right_from_square')).toBeNull()
    })

    it('disconnects from the session row and drops both blocks when it ends', async () => {
        const tunnelSessions = tunnelSessionsStub()
        setup(configStub(), profilesStub(), tunnelSessions)
        await ready()
        document.querySelector<HTMLElement>('.tunnels-only-session .nf-md-power_plug_off')!.parentElement!.click()
        await ready()
        expect(tunnelSessions.stop).toHaveBeenCalledWith('p-web')

        tunnelSessions.sessions.length = 0
        tunnelSessions.changed$.next()
        await ready()
        expect(document.querySelector('.tunnels-only-session')).toBeNull()
        expect(document.querySelector('.active-tunnel')).toBeNull()
    })
})

describe('SidebarPlusMountService', () => {
    function setupMount (sidebarPlus: Record<string, any>) {
        const config = configStub(sidebarPlus)
        const app = appStub()
        mounted = mount(() => null, [
            { provide: ConfigService, useValue: config },
            { provide: AppService, useValue: app },
            { provide: NotificationsService, useValue: { info: vi.fn(), error: vi.fn(), notice: vi.fn() } },
        ])
        const service = mounted.injector.get(SidebarPlusMountService)
        const chrome = mounted.injector.get(AppChromeService)
        return { config, app, service, chrome }
    }

    it('shows the tree and hides the native transfers menu by default, once ready', async () => {
        const { app, service, chrome } = setupMount({})
        expect(service.treeOn).toBe(false)
        app.ready$.next()
        app.ready$.complete()
        await settle()
        expect(service.treeOn).toBe(true)
        expect(chrome.hideNativeTransfers).toBe(true)
    })

    it('follows config changes: disabled, transfers shown natively', async () => {
        const { app, config, service, chrome } = setupMount({})
        app.ready$.next()
        app.ready$.complete()
        await settle()

        config.store.sidebarPlus.hideNativeTransfersMenu = false
        config.changed$.next()
        expect(chrome.hideNativeTransfers).toBe(false)
        expect(service.treeOn).toBe(true)

        config.store.sidebarPlus.enabled = false
        config.changed$.next()
        expect(service.treeOn).toBe(false)

        config.store.sidebarPlus.enabled = true
        config.changed$.next()
        expect(service.treeOn).toBe(true)
    })

    it('leaves the sidebar out of a docked window', async () => {
        const { app, config, service } = setupMount({})
        app.ready$.next()
        app.ready$.complete()
        await settle()
        expect(service.docked).toBe(false)
        ;(config.store.appearance as any).dock = 'top'
        config.changed$.next()
        expect(service.docked).toBe(true)
        ;(config.store.appearance as any).dock = 'off'
        config.changed$.next()
        expect(service.docked).toBe(false)
    })

    it('treeOn is reactive for the slot', async () => {
        const { app, config, service } = setupMount({})
        app.ready$.next()
        app.ready$.complete()
        await settle()
        let seen: boolean|null = null
        const { createRoot, createEffect } = await import('solid-js')
        const dispose = createRoot(d => {
            createEffect(() => service.treeOn, v => { seen = v })
            return d
        })
        flush()
        expect(seen).toBe(true)
        config.store.sidebarPlus.enabled = false
        config.changed$.next()
        await settle()
        expect(seen).toBe(false)
        dispose()
    })
})
