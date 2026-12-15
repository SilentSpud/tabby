import { afterEach, describe, expect, it, vi } from 'vitest'
import { OutputScanner } from './outputScanner'
import { ReUnloadTimer, UnloadedTerminal } from './xtermUnload'

describe('UnloadedTerminal', () => {
    it('counts only output towards the pending size', () => {
        const unloaded = new UnloadedTerminal(80, 24, true)
        unloaded.push('abc')
        unloaded.push({ cols: 100, rows: 30 })
        unloaded.push(() => null)
        expect(unloaded.pending).toHaveLength(3)
        expect(unloaded.pendingSize).toBe(3)
        expect(unloaded.overflowing).toBe(false)
        unloaded.push('x'.repeat(2 * 1024 * 1024))
        expect(unloaded.overflowing).toBe(true)
    })

    it('recovers the saved state and the tail of the output since', () => {
        const unloaded = new UnloadedTerminal(80, 24, true)
        unloaded.recoveryState = 'saved;'
        unloaded.push('one;')
        unloaded.push({ cols: 100, rows: 30 })
        unloaded.push('two')
        expect(unloaded.recoveryOutput()).toBe('saved;one;two')
        unloaded.push('y'.repeat(100 * 1024))
        expect(unloaded.recoveryOutput()).toBe('saved;' + 'y'.repeat(64 * 1024))
    })

    it('reports the scanned modes only once xterm is gone', () => {
        const unloaded = new UnloadedTerminal(80, 24, true)
        unloaded.scanner = new OutputScanner({ bracketedPaste: true, alternateScreen: false, mouseTracking: false })
        expect(unloaded.scannedModes).toBeUndefined()
        unloaded.phase = 'unloaded'
        expect(unloaded.scannedModes?.bracketedPaste).toBe(true)
        unloaded.phase = 'loading'
        expect(unloaded.scannedModes).toBeDefined()
    })

    it('proposes a size from the kept geometry', () => {
        const unloaded = new UnloadedTerminal(80, 24, true)
        const element = document.createElement('div')
        element.style.width = '400px'
        element.style.height = '200px'
        document.body.append(element)
        expect(unloaded.proposeSize(element)).toBeUndefined()
        unloaded.geometry = { cellWidth: 10, cellHeight: 20, paddingH: 0, paddingV: 0, scrollbar: 0 }
        expect(unloaded.proposeSize(element)).toEqual({ cols: 40, rows: 10 })
        element.remove()
    })
})

describe('ReUnloadTimer', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    it('unloads 30 s after it is scheduled unless cancelled', () => {
        vi.useFakeTimers()
        const unload = vi.fn()
        const timer = new ReUnloadTimer(unload)
        timer.schedule()
        vi.advanceTimersByTime(29_999)
        expect(unload).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
        expect(unload).toHaveBeenCalledTimes(1)

        timer.schedule()
        timer.cancel()
        vi.advanceTimersByTime(30_000)
        expect(unload).toHaveBeenCalledTimes(1)
    })

    it('retries an unload held by a program status once the status clears', () => {
        vi.useFakeTimers()
        const unload = vi.fn()
        const timer = new ReUnloadTimer(unload)
        timer.programStatusChanged(null)
        vi.advanceTimersByTime(30_000)
        expect(unload).not.toHaveBeenCalled()

        timer.heldByStatus = true
        timer.programStatusChanged({ state: 'working', label: 'Working' })
        vi.advanceTimersByTime(30_000)
        expect(unload).not.toHaveBeenCalled()
        timer.programStatusChanged(null)
        vi.advanceTimersByTime(30_000)
        expect(unload).toHaveBeenCalledTimes(1)
        expect(timer.heldByStatus).toBe(false)
    })
})
