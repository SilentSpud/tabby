import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarPlusVisibilityService } from '../../visibility.service'
import { MAX_WIDTH, MIN_WIDTH, SidebarLayout, WIDTH_SAVE_DELAY_MS } from './layout'

const down = (clientX: number) => new MouseEvent('mousedown', { clientX })

describe('SidebarLayout', () => {
    beforeEach(() => {
        window.localStorage.clear()
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('resizes within its bounds and saves the width once the drag settles', () => {
        const layout = new SidebarLayout(new SidebarPlusVisibilityService())
        expect(layout.width.peek()).toBe(300)
        layout.resizeTo(500)
        expect(layout.width.peek()).toBe(300)
        layout.startResize(down(100))
        layout.resizeTo(150)
        expect(layout.width.peek()).toBe(350)
        expect(window.localStorage.sidebarPlusTreeWidth).toBeUndefined()
        vi.advanceTimersByTime(WIDTH_SAVE_DELAY_MS)
        expect(window.localStorage.sidebarPlusTreeWidth).toBe('350')
        layout.resizeTo(10_000)
        expect(layout.width.peek()).toBe(MAX_WIDTH)
        layout.resizeTo(-10_000)
        layout.stopResize()
        expect(window.localStorage.sidebarPlusTreeWidth).toBe(String(MIN_WIDTH))
        expect(layout.resizing.peek()).toBe(false)
        layout.dispose()
    })

    it('follows the mode however it is switched', () => {
        const visibility = new SidebarPlusVisibilityService()
        const layout = new SidebarLayout(visibility)
        layout.setMode('collapsed')
        expect(layout.collapsed).toBe(true)
        visibility.toggle()
        expect(layout.mode.peek()).toBe('shown')
        visibility.setMode('hidden')
        expect(layout.hidden).toBe(true)
        expect(layout.collapsed).toBe(false)
        layout.dispose()
    })
})
