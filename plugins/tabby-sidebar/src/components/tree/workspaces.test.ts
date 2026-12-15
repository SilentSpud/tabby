import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWorkspacePayload } from '../../workspaceShare'
import { WorkspacesModel } from './workspaces'

function workspace (id: string, extra: Record<string, any> = {}): any {
    return { id, name: id.toUpperCase(), hiddenProfileIds: [], hiddenGroupIds: [], favorites: [], favoriteGroups: [], groupOrder: {}, profileOrder: {}, ...extra }
}

function setup (sidebarPlus: Record<string, any> = {}, snapshot: any = { raw: [], hiddenImportedSshIds: new Set() }) {
    const config: any = { store: { sidebarPlus }, save: vi.fn(async () => undefined) }
    const platform: any = { readClipboard: vi.fn(async () => ''), setClipboard: vi.fn() }
    const notices: any = { notice: vi.fn(), error: vi.fn() }
    const settings: any = { showWorkspaces: true, showActiveToggle: true }
    const model = new WorkspacesModel(config, platform, notices, { instant: (s: string) => s } as any, settings, () => snapshot)
    model.loaded(sidebarPlus.workspaces ?? [], model.selectedId())
    return { model, config, platform, notices, settings }
}

beforeEach(() => {
    window.localStorage.clear()
})

describe('WorkspacesModel', () => {
    it('selects a workspace, remembered per machine, and falls back while the block is off', () => {
        const { model, settings } = setup({ workspaces: [workspace('a')] })
        model.hiddenPanel.set(true)
        model.select('a')
        expect(model.active()?.id).toBe('a')
        expect(model.hiddenPanel.peek()).toBe(false)
        expect(window.localStorage.sidebarPlusActiveWorkspace).toBe('a')

        settings.showWorkspaces = false
        model.reconcile()
        expect(model.active()).toBeNull()
        model.loaded(model.list.peek(), 'all')
        expect(window.localStorage.sidebarPlusActiveWorkspace).toBe('a')
        settings.showWorkspaces = true
        model.reconcile()
        expect(model.active()?.id).toBe('a')
    })

    it('pins on "All" in the top-level list and in a workspace in its own', () => {
        const ws = workspace('a')
        const { model, config } = setup({ workspaces: [ws] })
        model.toggleFavorite({ id: 'p1' } as any)
        expect(config.store.sidebarPlus.favorites).toEqual(['p1'])
        model.select('a')
        expect(model.isFavorite({ id: 'p1' } as any)).toBe(false)
        model.toggleFavorite({ id: 'p2' } as any)
        model.toggleFavoriteGroup({ id: 'g1' } as any)
        expect(ws.favorites).toEqual(['p2'])
        expect(model.isFavoriteGroup({ id: 'g1' } as any)).toBe(true)
        model.toggleFavorite({ id: 'p2' } as any)
        expect(ws.favorites).toEqual([])
        expect(config.save).toHaveBeenCalledTimes(4)
    })

    it('puts "Pinned" in front, pinned hidden servers included', () => {
        const { model } = setup({ favorites: ['p2', 'ssh'] })
        const groups = [{ id: 'g', name: 'G', profiles: [{ id: 'p1' }, { id: 'p2' }] }] as any[]
        const result = model.withFavorites(groups, null, groups, [{ id: 'ssh' } as any])
        expect(result[0]).toMatchObject({ id: 'favorites', name: 'Pinned', collapsed: false })
        expect(result[0].profiles!.map(p => p.id)).toEqual(['p2', 'ssh'])
        expect(model.withFavorites(groups, workspace('x'), groups, [])).toBe(groups)
    })

    it('hides from the active workspace and shows again', async () => {
        const ws = workspace('a')
        const raw = [{ id: 'g1', name: 'G1', profiles: [{ id: 'p1', name: 'P1' }] }]
        const { model, config } = setup({ workspaces: [ws] }, { raw, hiddenImportedSshIds: new Set() })
        expect(await model.hide({ profile: { id: 'p1' } as any })).toBe(false)
        model.select('a')
        expect(await model.hide({ profile: { id: 'p1' } as any })).toBe(true)
        expect(await model.hide({ group: { id: 'g1' } as any })).toBe(true)
        expect(model.hiddenProfiles().map(p => p.id)).toEqual(['p1'])
        expect(model.hiddenGroups().map(g => g.id)).toEqual(['g1'])
        expect(config.store.sidebarPlus.workspaces[0].hiddenProfileIds).toEqual(['p1'])
        await model.restoreProfile({ id: 'p1' } as any)
        await model.restoreGroup({ id: 'g1' } as any)
        expect(ws.hiddenProfileIds).toEqual([])
        expect(ws.hiddenGroupIds).toEqual([])
    })

    it('creates, renames, colours and removes workspaces in the stored list', async () => {
        const { model, config } = setup({ workspaces: [] })
        expect(await model.create('  ')).toBeNull()
        const id = (await model.create(' Prod '))!
        const stored = () => config.store.sidebarPlus.workspaces
        expect(stored()).toEqual([expect.objectContaining({ id, name: 'Prod', favorites: [] })])
        const row = model.rows()[0]
        expect(await model.rename(id, 'Production')).toBe(true)
        await model.setColor(id, '#f00')
        expect(stored()[0]).toMatchObject({ name: 'Production', color: '#f00' })
        expect(model.rows()[0]).toMatchObject({ name: 'Production', color: '#f00' })
        expect(row.name).toBe('Prod')
        await model.setColor(id, null)
        expect('color' in stored()[0]).toBe(false)
        await model.remove(id)
        expect(stored()).toEqual([])
    })

    it('imports from the clipboard under a fresh id and a free name', async () => {
        const { model, config, platform, notices } = setup({ workspaces: [workspace('a', { name: 'Ops' })] })
        expect(await model.importFromClipboard()).toBe(false)
        expect(notices.error).toHaveBeenCalled()
        const payload = buildWorkspacePayload(workspace('a', { name: 'Ops', hiddenProfileIds: ['p'] }))
        platform.readClipboard.mockImplementation(async () => JSON.stringify(payload))
        expect(await model.importFromClipboard()).toBe(true)
        const created = config.store.sidebarPlus.workspaces[1]
        expect(created.id).not.toBe('a')
        expect(created.name).not.toBe('Ops')
        expect(created.hiddenProfileIds).toEqual(['p'])
        expect(notices.notice).toHaveBeenCalled()
    })

    it('narrows to open profiles only while the block is on', () => {
        const { model, settings } = setup()
        expect(model.narrowedToOpen()).toBe(false)
        model.toggleActiveOnly()
        expect(model.narrowedToOpen()).toBe(true)
        expect(window.localStorage.sidebarPlusActiveOnly).toBe('1')
        settings.showActiveToggle = false
        expect(model.narrowedToOpen()).toBe(false)
    })
})
