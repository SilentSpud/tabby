import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isSelfOrDescendant, renameOrderKey, TreeIds } from './treeIds'

function setup (sidebarPlus: Record<string, any>, raw: any[] = []) {
    const config = {
        store: {
            groups: [{ id: 'g1' }, { id: 'g2' }],
            profiles: [{ id: 'p1' }],
            sidebarPlus,
        },
    } as any
    const snippets = { forget: vi.fn(), migrate: vi.fn() }
    const annotations = { moveNote: vi.fn(), setTags: vi.fn() }
    return { config, snippets, annotations, ids: new TreeIds(config, snippets as any, annotations as any, () => raw) }
}

const workspace = (extra: Record<string, any> = {}) => ({
    id: 'w', name: 'W', hiddenGroupIds: [], hiddenProfileIds: [], favorites: [], favoriteGroups: [], groupOrder: {}, profileOrder: {}, ...extra,
})

describe('TreeIds', () => {
    beforeEach(() => {
        window.localStorage.clear()
    })

    it('prunes dead ids from every order map, keeping provider entries and the synthetic keys', () => {
        const { config, ids } = setup({
            groupOrder: { root: ['g1', 'dead', 'built-in'], dead: ['g2'], ungrouped: [] },
            workspaces: [workspace({ profileOrder: { g1: ['p1', 'gone', 'builtin-p'] } })],
        }, [{ id: 'built-in', profiles: [{ id: 'builtin-p' }] }])
        ids.pruneOrders()
        expect(config.store.sidebarPlus.groupOrder).toEqual({ root: ['g1', 'built-in'], ungrouped: [] })
        expect(config.store.sidebarPlus.workspaces[0].profileOrder).toEqual({ g1: ['p1', 'builtin-p'] })
    })

    it('does not wipe the orders when the store is empty', () => {
        const { config, ids } = setup({ groupOrder: { root: ['g1'] } })
        config.store.groups = []
        ids.pruneOrders()
        expect(config.store.sidebarPlus.groupOrder).toEqual({ root: ['g1'] })
    })

    it('forgets a deleted folder everywhere', () => {
        window.localStorage.sidebarPlusGroupCollapsed = JSON.stringify({ g2: true, g1: false })
        const { config, ids, snippets, annotations } = setup({
            favoriteGroups: ['g2'],
            workspaces: [workspace({ hiddenGroupIds: ['g2'], favoriteGroups: ['g2', 'g1'] })],
        })
        ids.forget('group', 'g2')
        expect(config.store.sidebarPlus.favoriteGroups).toEqual([])
        expect(config.store.sidebarPlus.workspaces[0]).toMatchObject({ hiddenGroupIds: [], favoriteGroups: ['g1'] })
        expect(snippets.forget).toHaveBeenCalledWith('g2')
        expect(annotations.moveNote).toHaveBeenCalledWith('g2', null)
        expect(JSON.parse(window.localStorage.sidebarPlusGroupCollapsed)).toEqual({ g1: false })
    })

    it('carries a folder\'s state to its new id', () => {
        window.localStorage.sidebarPlusGroupCollapsed = JSON.stringify({ old: true })
        const { config, ids, snippets } = setup({
            favoriteGroups: ['old'],
            groupOrder: { root: ['old'], old: ['child'] },
            workspaces: [workspace({ hiddenGroupIds: ['old'], profileOrder: { old: ['p1'] } })],
        })
        ids.migrateGroup('old', 'new')
        expect(config.store.sidebarPlus.favoriteGroups).toEqual(['new'])
        expect(config.store.sidebarPlus.groupOrder).toEqual({ root: ['new'], new: ['child'] })
        expect(config.store.sidebarPlus.workspaces[0]).toMatchObject({ hiddenGroupIds: ['new'], profileOrder: { new: ['p1'] } })
        expect(snippets.migrate).toHaveBeenCalledWith('old', 'new')
        expect(JSON.parse(window.localStorage.sidebarPlusGroupCollapsed)).toEqual({ new: true })
    })
})

describe('helpers', () => {
    it('renameOrderKey renames values and the key', () => {
        const order = { root: ['a', 'b'], a: ['c'] }
        renameOrderKey(order, 'a', 'z')
        expect(order).toEqual({ root: ['z', 'b'], z: ['c'] })
    })

    it('isSelfOrDescendant walks up the parents', () => {
        const groups = [{ id: 'a' }, { id: 'b', parentGroupId: 'a' }, { id: 'c', parentGroupId: 'b' }] as any
        expect(isSelfOrDescendant(groups, 'c', 'a')).toBe(true)
        expect(isSelfOrDescendant(groups, 'a', 'a')).toBe(true)
        expect(isSelfOrDescendant(groups, 'a', 'c')).toBe(false)
    })
})
