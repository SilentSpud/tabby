import { describe, expect, it, vi } from 'vitest'
import type { DropListRef } from 'tabby-core'
import { SelectionModel } from './selection'
import { TreeDrop } from './treeDrop'

function list<T> (id: string, data: T): DropListRef<T> {
    const element = document.createElement('div')
    element.id = id
    return { element, data }
}

function setup (opts: { workspace?: any, hoveredProfile?: string|null, hoveredGroup?: string|null } = {}) {
    const groups: any[] = [
        { id: 'a', name: 'A', editable: true, profiles: [{ id: 'a1', weight: 0 }, { id: 'a2', weight: 1 }, { id: 'a3', weight: 2 }] },
        { id: 'b', name: 'B', editable: true, profiles: [{ id: 'b1', weight: 0 }] },
        { id: 'c', name: 'C', editable: true, profiles: [] },
    ]
    const config: any = { store: { sidebarPlus: { workspaces: opts.workspace ? [opts.workspace] : [] } }, save: vi.fn(async () => undefined) }
    let nextId = 0
    const profiles: any = {
        writeProfile: vi.fn(async () => undefined),
        newProfileGroup: vi.fn(async (group: any) => { group.id = `new-${nextId++}` }),
        deleteProfileGroup: vi.fn(async () => undefined),
        getProfileGroups: vi.fn(async () => structuredClone(groups)),
    }
    const ids: any = { pruneOrders: vi.fn(), migrateGroup: vi.fn() }
    const selection = new SelectionModel()
    const drag: any = { hoveredProfileId: { peek: () => opts.hoveredProfile ?? null }, hoveredGroupId: { peek: () => opts.hoveredGroup ?? null } }
    const tree: any = { profileGroups: groups, snapshot: { peek: () => ({ raw: groups }) }, touch: vi.fn() }
    const workspaces: any = { active: () => opts.workspace ?? null, list: { peek: () => config.store.sidebarPlus.workspaces } }
    const drop = new TreeDrop(config, profiles, { error: vi.fn() } as any, { instant: (s: string) => s } as any, ids, selection, drag, tree, workspaces)
    return { drop, groups, config, profiles, ids, selection, tree }
}

const ids = (profiles: any[]) => profiles.map(p => p.id)

describe('TreeDrop', () => {
    it('moves a profile to another folder and rewrites both orders on "All"', async () => {
        const { drop, groups, profiles, config, tree } = setup()
        const from = list('profiles-a', groups[0].profiles)
        const to = list('profiles-b', groups[1].profiles)
        await drop.onProfileDrop({ item: groups[0].profiles[0], previousIndex: 0, currentIndex: 1, previousList: from, list: to, isPointerOverContainer: true }, groups[1])
        expect(ids(groups[0].profiles)).toEqual(['a2', 'a3'])
        expect(ids(groups[1].profiles)).toEqual(['b1', 'a1'])
        expect(groups[1].profiles[1]).toMatchObject({ group: 'b', weight: 1 })
        expect(groups[0].profiles[0].weight).toBe(0)
        expect(profiles.writeProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }))
        expect(tree.touch).toHaveBeenCalled()
        expect(config.save).toHaveBeenCalled()
    })

    it('ignores a drop on a view, and drops out of "Pinned" without writing its order', async () => {
        const { drop, groups, profiles } = setup()
        const pinned = { id: 'favorites', editable: false, profiles: [groups[0].profiles[0]] }
        await drop.onProfileDrop({ item: null, previousIndex: 0, currentIndex: 0, previousList: list('profiles-a', groups[0].profiles), list: list('profiles-favorites', pinned.profiles), isPointerOverContainer: true }, pinned as any)
        expect(profiles.writeProfile).not.toHaveBeenCalled()

        await drop.onProfileDrop({ item: null, previousIndex: 0, currentIndex: 0, previousList: list('profiles-favorites', pinned.profiles), list: list('profiles-c', groups[2].profiles), isPointerOverContainer: true }, groups[2])
        expect(profiles.writeProfile).toHaveBeenCalledTimes(1)
        expect(ids(groups[2].profiles)).toEqual(['a1'])
    })

    it('reorders within a folder below the hovered row, in the workspace order', async () => {
        const workspace = { id: 'w', profileOrder: {}, groupOrder: {} }
        const { drop, groups, profiles } = setup({ workspace, hoveredProfile: 'a3' })
        const same = list('profiles-a', groups[0].profiles)
        await drop.onProfileDrop({ item: null, previousIndex: 0, currentIndex: 1, previousList: same, list: same, isPointerOverContainer: true }, groups[0])
        expect(ids(groups[0].profiles)).toEqual(['a2', 'a3', 'a1'])
        expect(workspace.profileOrder).toEqual({ a: ['a2', 'a3', 'a1'] })
        expect(profiles.writeProfile).not.toHaveBeenCalled()
    })

    it('carries a whole selection to the top of a folder, or below the row it landed on', async () => {
        const { drop, groups, selection, profiles } = setup({ hoveredProfile: 'b1' })
        selection.toggle(groups[0].profiles[0], groups[0])
        selection.toggle(groups[0].profiles[2], groups[0])
        await drop.onProfileDrop({ item: null, previousIndex: 0, currentIndex: 0, previousList: list('profiles-a', groups[0].profiles), list: list('profiles-b', groups[1].profiles), isPointerOverContainer: true }, groups[1])
        const written = profiles.writeProfile.mock.calls.map((c: any[]) => c[0])
        expect([...new Set(written.filter((p: any) => p.group === 'b').map((p: any) => p.id))]).toEqual(['a1', 'a3'])
        // b1, a1, a3 by weight
        expect(groups[0].profiles.find((p: any) => p.id === 'a3').weight).toBe(2)
        expect(groups[0].profiles.find((p: any) => p.id === 'a1').weight).toBe(1)
        expect(selection.active).toBe(false)
        expect(selection.notice.peek()).toBe('{count} profiles moved to "{where}"')

        selection.toggle(groups[1].profiles[0], groups[1])
        await drop.moveSelection(groups[2])
        expect(groups[1].profiles[0].group).toBe('c')
    })

    it('reorders folders in the "All" order and in a workspace\'s own', async () => {
        const { drop, groups, config } = setup()
        const root = list('groups-root', [...groups])
        await drop.onGroupDrop({ item: null, previousIndex: 0, currentIndex: 2, previousList: root, list: root, isPointerOverContainer: true }, null)
        expect(config.store.sidebarPlus.groupOrder).toEqual({ root: ['b', 'c', 'a'] })

        const workspace = { id: 'w', groupOrder: {} as Record<string, string[]>, profileOrder: {} }
        const scoped = setup({ workspace })
        const root2 = list('groups-root', [...scoped.groups])
        await scoped.drop.onGroupDrop({ item: null, previousIndex: 2, currentIndex: 0, previousList: root2, list: root2, isPointerOverContainer: true }, null)
        expect(workspace.groupOrder.root).toEqual(['c', 'a', 'b'])
        expect(scoped.config.store.sidebarPlus.groupOrder).toBeUndefined()
    })

    it('nests a folder dragged onto another one under a fresh id, migrating its content', async () => {
        const { drop, groups, profiles, ids: treeIds, config } = setup({ hoveredGroup: 'b' })
        const root = list('groups-root', [...groups])
        await drop.onGroupDrop({ item: null, previousIndex: 0, currentIndex: 1, previousList: root, list: root, isPointerOverContainer: true }, null)
        expect(profiles.newProfileGroup).toHaveBeenCalledWith(expect.objectContaining({ name: 'A', parentGroupId: 'b' }), { genId: true })
        expect(profiles.writeProfile).toHaveBeenCalledTimes(3)
        expect(treeIds.migrateGroup).toHaveBeenCalledWith('a', 'new-0')
        expect(profiles.deleteProfileGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
        expect(groups[0].id).toBe('new-0')
        expect(config.store.sidebarPlus.groupOrder).toEqual({ root: ['b', 'c'] })
    })
})
