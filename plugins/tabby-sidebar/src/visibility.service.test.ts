import { beforeEach, describe, expect, it } from 'vitest'
import { SidebarPlusVisibilityService } from './visibility.service'

describe('SidebarPlusVisibilityService', () => {
    beforeEach(() => window.localStorage.clear())

    it('reads the hidden state saved before collapsing existed', () => {
        window.localStorage.sidebarPlusHidden = '1'
        expect(new SidebarPlusVisibilityService().mode).toBe('hidden')
    })

    it('toggles hidden and collapsed apart, both back to shown', () => {
        const v = new SidebarPlusVisibilityService()
        const seen: boolean[] = []
        v.changed.subscribe(h => seen.push(h))
        v.toggleCollapsed()
        expect(v.mode).toBe('collapsed')
        v.toggle()
        expect(v.mode).toBe('shown')
        v.toggle()
        expect(v.mode).toBe('hidden')
        v.toggleCollapsed()
        expect(v.mode).toBe('shown')
        expect(seen).toEqual([true, false, true, false])
        expect(new SidebarPlusVisibilityService().mode).toBe('shown')
    })
})
