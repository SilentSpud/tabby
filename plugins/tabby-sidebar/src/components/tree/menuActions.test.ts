import { describe, expect, it, vi } from 'vitest'

vi.mock('../../host', () => ({
    SSHTabComponent: class {},
    BaseTerminalTabComponent: class {},
    SettingsTabProvider: class {},
    editProfileModalComponent: () => null,
}))

import { ContextMenuModel } from './contextMenu'
import { SelectionModel } from './selection'
import * as act from './menuActions'

const translate: any = { instant: (s: string, p?: Record<string, string|number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(p?.[k] ?? `{${k}}`)) }

function setup () {
    const raw: any[] = [
        { id: 'g1', name: 'G1', editable: true, profiles: [{ id: 'p1', name: 'web', group: 'g1', icon: 'a' }, { id: 'p2', name: 'web - Copy', group: 'g1' }] },
        { id: 'g2', name: 'G2', editable: true, parentGroupId: 'g1', profiles: [] },
        { id: 'empty', name: 'Empty', editable: true, profiles: [] },
    ]
    const services: any = {
        config: { store: { sidebarPlus: {} }, save: vi.fn(async () => undefined) },
        profiles: {
            writeProfile: vi.fn(async () => undefined),
            writeProfileGroup: vi.fn(async () => undefined),
            newProfile: vi.fn(async (p: any) => { p.id = 'new' }),
            newProfileGroup: vi.fn(async () => undefined),
            deleteProfile: vi.fn(async () => undefined),
            deleteProfileGroup: vi.fn(async () => undefined),
        },
        modals: { open: vi.fn(() => ({ result: Promise.resolve(null) })) },
        notifications: { error: vi.fn() },
        translate,
    }
    const menu = new ContextMenuModel()
    const selection = new SelectionModel()
    const cx: any = {
        services,
        menu,
        selection,
        tree: { snapshot: { peek: () => ({ raw }) }, profileGroups: raw, favoritesChanged: vi.fn(), refresh: vi.fn(async () => undefined) },
        drop: { canMoveSelectionTo: (g: any) => selection.active && (g.editable || g.id === 'ungrouped'), moveSelection: vi.fn(async () => undefined) },
        annotations: { copyNote: vi.fn(), setTags: vi.fn(), tagsFor: () => ['t'] },
        ids: { forget: vi.fn() },
        workspaces: { active: () => null, select: vi.fn(), toggleFavorite: vi.fn() },
        launcher: { launch: vi.fn(async () => undefined) },
    }
    return { cx, raw, services, menu, selection }
}

const click = (x = 10, y = 20) => new MouseEvent('contextmenu', { clientX: x, clientY: y, cancelable: true })

describe('ContextMenuModel and the menu actions', () => {
    it('opens one target at a time and closes back to the menu mode', () => {
        const { cx, menu, raw } = setup()
        act.openGroupMenu(cx, click(), raw[0])
        expect(menu.group()).toBe(raw[0])
        expect([menu.x(), menu.y()]).toEqual([10, 20])
        act.openRename(cx)
        expect(menu.is('rename')).toBe(true)
        expect(menu.input()).toBe('G1')
        act.openProfileMenu(cx, click(), raw[0].profiles[0])
        expect(menu.group()).toBeNull()
        expect(menu.is('menu')).toBe(true)
        menu.close()
        expect(menu.profile()).toBeNull()
    })

    it('opens "Ungrouped" only to take a selection, and drops a selection right-clicked outside', () => {
        const { cx, menu, selection, raw } = setup()
        const ungrouped = { id: 'ungrouped', editable: false }
        act.openGroupMenu(cx, click(), ungrouped as any)
        expect(menu.group()).toBeNull()
        selection.toggle(raw[0].profiles[0], raw[0])
        act.openGroupMenu(cx, click(), ungrouped as any)
        expect(menu.group()).toBe(ungrouped)
        act.openProfileMenu(cx, click(), raw[0].profiles[1])
        expect(selection.active).toBe(false)
    })

    it('renames a profile through a copy, leaving the tree node for the rebuild', async () => {
        const { cx, menu, raw, services } = setup()
        const node = raw[0].profiles[0]
        act.openProfileMenu(cx, click(), node)
        act.openRename(cx)
        menu.input.set('  api  ')
        await act.confirmRename(cx)
        expect(services.profiles.writeProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1', name: 'api' }))
        expect(services.profiles.writeProfile.mock.calls[0][0]).not.toBe(node)
        expect(node.name).toBe('web')
        expect(menu.profile()).toBeNull()
    })

    it('hands the icon picker a copy of the profile', async () => {
        const { cx, raw, services } = setup()
        act.openProfileMenu(cx, click(), raw[0].profiles[0])
        await act.openIconPicker(cx)
        const { profile } = services.modals.open.mock.calls[0][1]
        expect(profile).toEqual(raw[0].profiles[0])
        expect(profile).not.toBe(raw[0].profiles[0])
    })

    it('duplicates under the next free name, with the note and tags', async () => {
        const { cx, raw, services } = setup()
        await act.duplicateProfile(cx, raw[0].profiles[0])
        const copy = services.profiles.newProfile.mock.calls[0][0]
        expect(copy.name).toBe('web - Copy 2')
        expect(cx.annotations.copyNote).toHaveBeenCalledWith('p1', 'new')
        expect(cx.annotations.setTags).toHaveBeenCalledWith('new', ['t'])
        expect(act.nextFreeName('x', new Set(['x', 'x 2']))).toBe('x 3')
    })

    it('refuses to delete a folder that still holds anything', async () => {
        const { cx, raw, services } = setup()
        await act.deleteGroup(cx, raw[0])
        expect(services.profiles.deleteProfileGroup).not.toHaveBeenCalled()
        expect(services.notifications.error).toHaveBeenCalledWith('Cannot delete "G1"', expect.stringContaining('Empty it first'))
        await act.deleteGroup(cx, raw[2])
        expect(services.profiles.deleteProfileGroup).toHaveBeenCalledWith(raw[2])
        expect(cx.ids.forget).toHaveBeenCalledWith('group', 'empty')
    })

    it('opens the tunnel editor on the profile it is given, whatever the menu holds', async () => {
        const { cx, raw, services } = setup()
        cx.sessions = { isTunnelLive: () => false, liveTabFor: () => null, hasTunnelSession: () => false }
        await act.openProfileTunnels(cx, raw[0].profiles[1])
        expect(services.modals.open.mock.calls[0][1].profile).toBe(raw[0].profiles[1])
    })
})
