import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEffect, createRoot, flush } from 'solid-js'
import { ProfilesService } from 'tabby-core'
import { TreeModel, TreeWorkspaces } from './treeModel'

function seedGroups (): any[] {
    return [
        { id: 'g-prod', name: 'Prod', editable: true, profiles: [
            { id: 'p-web', name: 'web-1', type: 'local', options: { host: 'web.example' }, weight: 1 },
            { id: 'p-db', name: 'db-1', type: 'local', options: {}, weight: 0 },
        ] },
        { id: 'g-nested', name: 'Nested', editable: true, parentGroupId: 'g-prod', profiles: [
            { id: 'p-deep', name: 'deep-1', type: 'local', options: {}, weight: 0 },
        ] },
        { id: 'g-stage', name: 'Staging', editable: true, profiles: [
            { id: 'p-stage', name: 'stage-1', type: 'local', options: {}, weight: 0 },
        ] },
    ]
}

function setup (opts: { workspaces?: any[], activeId?: string, open?: string[], narrowed?: boolean } = {}) {
    const config: any = {
        store: {
            sidebarPlus: { workspaces: opts.workspaces ?? [] },
            terminal: { showBuiltinProfiles: false },
            profileBlacklist: [],
            profiles: [],
            groups: [],
        },
    }
    const profiles: any = {
        getProfileGroups: vi.fn(async () => structuredClone(seedGroups())),
        getProfiles: vi.fn(async () => seedGroups().flatMap(g => g.profiles)),
        buildGroupTree: ProfilesService.prototype.buildGroupTree,
    }
    let activeId = opts.activeId ?? 'all'
    const workspaces: TreeWorkspaces = {
        selectedId: () => activeId,
        loaded: (_list, id) => { activeId = id },
        withFavorites: groups => groups,
        active: () => null,
        narrowedToOpen: () => !!opts.narrowed,
    }
    const settings: any = { hideImportedSsh: false, showBuiltinFolder: false, showNotes: false, showTags: false, fuzzySearch: false, clearSearchOnLaunch: false }
    const annotations: any = { noteFor: () => '', tagsFor: () => [] }
    const snippets: any = { useGroups: vi.fn() }
    const launch = vi.fn(async () => undefined)
    const open = new Set(opts.open ?? [])
    const tree = new TreeModel(config, profiles, { instant: (s: string) => s } as any, snippets, settings, annotations, workspaces, id => open.has(id), launch)
    return { tree, config, profiles, settings, launch, activeId: () => activeId }
}

const names = (groups: any[]): string[] => groups.map(g => g.name)

beforeEach(() => {
    window.localStorage.clear()
})

describe('TreeModel', () => {
    it('builds the nested tree, profiles by weight', async () => {
        const { tree } = setup()
        await tree.start()
        const roots = tree.rootGroups.peek()
        expect(names(roots)).toEqual(['Prod', 'Staging'])
        expect(names(roots[0].children!)).toEqual(['Nested'])
        expect(roots[0].profiles!.map(p => p.name)).toEqual(['db-1', 'web-1'])
    })

    it('filters by the active workspace and keeps the snapshot whole', async () => {
        const { tree } = setup({ activeId: 'ws', workspaces: [{ id: 'ws', name: 'W', hiddenGroupIds: ['g-stage'], hiddenProfileIds: ['p-db'] }] })
        await tree.start()
        expect(names(tree.rootGroups.peek())).toEqual(['Prod'])
        expect(tree.rootGroups.peek()[0].profiles!.map(p => p.id)).toEqual(['p-web'])
        expect(tree.snapshot.peek().raw.map(g => g.id)).toContain('g-stage')
    })

    it('hides the .ssh/config folder also when every server in it is hidden', async () => {
        const { tree, config, profiles, settings } = setup()
        const imported = { id: 'ssh-config', name: 'Imported from .ssh/config', editable: false, profiles: [
            { id: 'openssh-config:a', name: 'a', type: 'ssh', isBuiltin: true, options: {} },
            { id: 'openssh-config:b', name: 'b', type: 'ssh', isBuiltin: true, options: {} },
        ] }
        profiles.getProfileGroups.mockImplementation(async () => structuredClone([...seedGroups(), imported]))
        config.store.profileBlacklist = ['openssh-config:a', 'openssh-config:b']
        await tree.start()
        expect(names(tree.rootGroups.peek())).toContain('Imported from .ssh/config')
        settings.hideImportedSsh = true
        await tree.refresh()
        expect(names(tree.rootGroups.peek())).toEqual(['Prod', 'Staging'])
    })

    it('falls back to "All" when the active workspace is gone', async () => {
        const { tree, activeId } = setup({ activeId: 'gone' })
        await tree.start()
        expect(activeId()).toBe('all')
        expect(names(tree.rootGroups.peek())).toEqual(['Prod', 'Staging'])
    })

    it('keeps unchanged nodes across a rebuild', async () => {
        const { tree, profiles } = setup()
        await tree.start()
        const [prod, stage] = tree.rootGroups.peek()
        const web = prod.profiles!.find(p => p.id === 'p-web')
        const renamed = seedGroups()
        renamed[2].name = 'Stage'
        profiles.getProfileGroups.mockImplementation(async () => structuredClone(renamed))
        await tree.refresh()
        const [prod2, stage2] = tree.rootGroups.peek()
        expect(prod2).toBe(prod)
        expect(prod2.profiles!.find(p => p.id === 'p-web')).toBe(web)
        expect(stage2).not.toBe(stage)
        expect(stage2.name).toBe('Stage')
    })

    it('rebuilds on a config change only when the tree reads it', async () => {
        const { tree, config, profiles } = setup()
        await tree.start()
        await tree.configChanged()
        expect(profiles.getProfileGroups).toHaveBeenCalledTimes(1)
        config.store.profiles = [{ id: 'x' }]
        await tree.configChanged()
        expect(profiles.getProfileGroups).toHaveBeenCalledTimes(2)
    })

    it('searches names first, then hosts, with matching folders above, and lights the first row', async () => {
        const { tree } = setup()
        await tree.start()
        await tree.setFilter('web')
        const roots = tree.rootGroups.peek()
        expect(roots.map(g => g.id)).toEqual(['search'])
        expect(roots[0].profiles!.map(p => p.id)).toEqual(['p-web'])
        expect(tree.highlight.peek()).toEqual({ groupId: 'search', profileId: 'p-web' })
        expect(tree.filtering).toBe(true)

        await tree.setFilter('nest')
        expect(tree.rootGroups.peek().map(g => g.id)).toEqual(['g-nested', 'search'])

        tree.clearFilter()
        await Promise.resolve()
        expect(names(tree.rootGroups.peek())).toEqual(['Prod', 'Staging'])
        expect(tree.highlight.peek()).toBeNull()
    })

    it('moves the highlight with the arrows and launches with Enter', async () => {
        const { tree, launch } = setup()
        await tree.start()
        await tree.setFilter('-1')
        const key = (k: string, extra: KeyboardEventInit = {}) => tree.onFilterKeydown(new KeyboardEvent('keydown', { key: k, ...extra }))
        key('ArrowDown')
        const second = tree.highlight.peek()
        expect(second?.profileId).not.toBe(tree.visibleResultRows()[0].profile.id)
        key('ArrowUp')
        key('ArrowUp')
        expect(tree.highlight.peek()?.profileId).toBe(tree.visibleResultRows()[0].profile.id)
        key('Enter', { shiftKey: true })
        await Promise.resolve()
        expect(launch).toHaveBeenCalledWith(tree.visibleResultRows()[0].profile, true, expect.any(KeyboardEvent))
        // Alt reaches the launcher, which then opens another session beside an open tab
        key('Enter', { altKey: true })
        await Promise.resolve()
        expect(launch).toHaveBeenLastCalledWith(tree.visibleResultRows()[0].profile, false, expect.objectContaining({ altKey: true }))
    })

    it('folds a folder, persists it and notifies the view', async () => {
        const { tree } = setup()
        await tree.start()
        const prod = tree.rootGroups.peek()[0]
        const seen: boolean[] = []
        const dispose = createRoot(dispose => {
            createEffect(() => tree.isCollapsed(prod), v => { seen.push(v) })
            return dispose
        })
        flush()
        tree.toggleCollapse(prod)
        flush()
        expect(seen).toEqual([false, true])
        expect(JSON.parse(window.localStorage.sidebarPlusGroupCollapsed)).toEqual({ 'g-prod': true })
        expect(tree.anyGroupExpanded).toBe(true)
        tree.setAllCollapsed(true)
        expect(tree.anyGroupExpanded).toBe(false)
        expect(JSON.parse(window.localStorage.sidebarPlusGroupCollapsed)).toMatchObject({ 'g-prod': true, 'g-nested': true, 'g-stage': true, favorites: true })
        dispose()
    })

    it('narrows to the open profiles, folders forced open', async () => {
        const { tree } = setup({ open: ['p-deep'], narrowed: true })
        window.localStorage.sidebarPlusGroupCollapsed = JSON.stringify({ 'g-prod': true })
        await tree.start()
        const roots = tree.rootGroups.peek()
        expect(names(roots)).toEqual(['Prod'])
        expect(roots[0].collapsed).toBe(false)
        expect(roots[0].profiles).toEqual([])
        expect(roots[0].children!.map(g => g.id)).toEqual(['g-nested'])
        expect(tree.filtering).toBe(true)
    })
})
