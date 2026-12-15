import { describe, expect, it } from 'vitest'
import { computeWorkspaceFilterState, dropImportedSshConfig, moveSelectionWithinArray, parentGroupIdFromGroupContainerId, sortGroupIdsByDepthDesc } from './treeShape'

const profiles = (...ids: string[]) => ids.map(id => ({ id, name: id })) as any[]
const ids = (list: any[]) => list.map(p => p.id)

describe('moveSelectionWithinArray', () => {
    it('lands the block below the hovered row', () => {
        const data = profiles('a', 'b', 'c', 'd', 'e')
        moveSelectionWithinArray(data, new Set(['a', 'b']), 0, 'd')
        expect(ids(data)).toEqual(['c', 'd', 'a', 'b', 'e'])
    })

    it('anchors on the nearest unselected row above a hovered selected one, or the top', () => {
        const data = profiles('a', 'b', 'c', 'd')
        moveSelectionWithinArray(data, new Set(['c', 'd']), 0, 'd')
        expect(ids(data)).toEqual(['a', 'b', 'c', 'd'])
        const top = profiles('a', 'b', 'c')
        moveSelectionWithinArray(top, new Set(['a', 'c']), 0, 'a')
        expect(ids(top)).toEqual(['a', 'c', 'b'])
    })

    it('falls back to the drop index, counted without the selection', () => {
        const data = profiles('a', 'b', 'c', 'd')
        moveSelectionWithinArray(data, new Set(['a']), 3, null)
        expect(ids(data)).toEqual(['b', 'c', 'a', 'd'])
    })
})

describe('computeWorkspaceFilterState', () => {
    it('hides a hidden folder\'s descendants too', () => {
        const groups = [{ id: 'a' }, { id: 'b', parentGroupId: 'a' }, { id: 'c', parentGroupId: 'b' }, { id: 'd' }] as any
        const state = computeWorkspaceFilterState(groups, { hiddenGroupIds: ['a'], hiddenProfileIds: ['p'] } as any)
        expect([...state.hiddenGroupIds].sort()).toEqual(['a', 'b', 'c'])
        expect([...state.hiddenProfileIds]).toEqual(['p'])
        expect(computeWorkspaceFilterState(groups, null).hiddenGroupIds.size).toBe(0)
    })
})

describe('dropImportedSshConfig', () => {
    it('drops the ~/.ssh/config profiles and the read-only folder they empty, never a user folder', () => {
        const imported = { id: 'openssh-config:web', isBuiltin: true }
        const groups = [
            { id: 'ssh-config', editable: false, profiles: [imported] },
            { id: 'mine', editable: true, profiles: [{ ...imported, id: 'openssh-config:db' }] },
            { id: 'other', editable: true, profiles: [{ id: 'p' }] },
        ] as any[]
        expect([...dropImportedSshConfig(groups)].sort()).toEqual(['openssh-config:db', 'openssh-config:web', 'ssh-config'])
        expect(groups.map(g => g.profiles.length)).toEqual([0, 0, 1])
    })
})

describe('drop list ids', () => {
    it('sorts deepest folders first and maps the root list to null', () => {
        const groups = [{ id: 'a' }, { id: 'b', parentGroupId: 'a' }, { id: 'c', parentGroupId: 'b' }] as any
        expect(sortGroupIdsByDepthDesc(groups)).toEqual(['groups-c', 'groups-b', 'groups-a'])
        expect(parentGroupIdFromGroupContainerId('groups-root')).toBeNull()
        expect(parentGroupIdFromGroupContainerId('groups-x')).toBe('x')
    })
})
