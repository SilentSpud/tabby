import { describe, expect, it } from 'vitest'
import { Annotations } from './annotations'

function setup (sidebarPlus: Record<string, any> = {}, settings: Record<string, boolean> = {}) {
    const config = { store: { sidebarPlus } } as any
    return { config, annotations: new Annotations(config, { showNotes: true, showTags: true, ...settings } as any) }
}

describe('Annotations', () => {
    it('sets, copies, moves and clears notes without mutating the stored map', () => {
        const { config, annotations } = setup({ profileNotes: { a: 'memo' } })
        const before = config.store.sidebarPlus.profileNotes
        annotations.copyNote('a', 'b')
        expect(config.store.sidebarPlus.profileNotes).toEqual({ a: 'memo', b: 'memo' })
        expect(before).toEqual({ a: 'memo' })
        annotations.moveNote('b', 'c')
        annotations.moveNote('a', null)
        expect(config.store.sidebarPlus.profileNotes).toEqual({ c: 'memo' })
        annotations.setNote('c', '  ')
        expect(config.store.sidebarPlus.profileNotes).toEqual({})
    })

    it('hides note badges with the block, keeping the notes', () => {
        const { annotations } = setup({ profileNotes: { a: 'memo' } }, { showNotes: false })
        expect(annotations.hasNote('a')).toBe(false)
        expect(annotations.noteFor('a')).toBe('memo')
    })

    it('cleans tags, drops an emptied list and builds the pills', () => {
        const { config, annotations } = setup()
        annotations.setTags('a', [' web ', 'web', ''])
        expect(annotations.tagsFor('a')).toEqual(['web'])
        annotations.refreshTagPills()
        expect(annotations.tagPills.peek().get('a')?.map(p => p.text)).toEqual(['web'])
        annotations.setTags('a', [])
        expect(config.store.sidebarPlus.profileTags).toEqual({})
    })
})
