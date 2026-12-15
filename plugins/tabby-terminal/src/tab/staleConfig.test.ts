import { describe, expect, it, vi } from 'vitest'
import { StaleConfig } from './staleConfig'

function setup (visible: boolean, frontend = true) {
    const state = { visible }
    const configure = vi.fn(() => stale.configured(frontend))
    const stale = new StaleConfig(configure, () => state.visible)
    return { stale, configure, state }
}

describe('StaleConfig', () => {
    it('configures a shown tab right away', () => {
        const { stale, configure } = setup(true)
        stale.changed()
        expect(configure).toHaveBeenCalledTimes(1)
        stale.shown()
        expect(configure).toHaveBeenCalledTimes(1)
    })

    it('configures a hidden tab once it is shown, and only once', () => {
        const { stale, configure, state } = setup(false)
        stale.configured(true)
        stale.changed()
        stale.changed()
        expect(configure).not.toHaveBeenCalled()
        state.visible = true
        stale.shown()
        stale.shown()
        expect(configure).toHaveBeenCalledTimes(1)
    })

    it('starts stale', () => {
        const { stale, configure } = setup(false)
        stale.shown()
        expect(configure).toHaveBeenCalledTimes(1)
    })

    it('stays stale while there is no frontend to configure', () => {
        const { stale, configure } = setup(false, false)
        stale.shown()
        stale.shown()
        expect(configure).toHaveBeenCalledTimes(2)
    })
})
