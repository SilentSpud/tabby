import { afterEach, describe, expect, it, vi } from 'vitest'
import { TauriShellProvider } from './shells'

function provider (identification = 'wt') {
    const detectShells = vi.fn(async () => [{ id: 'bash', name: 'Bash', command: '/bin/bash', args: [], env: {} }])
    const config: any = { store: { terminal: { identification } } }
    const shells = new TauriShellProvider(
        { system: { detectShells } } as any,
        { instant: (key: string) => key } as any,
        config,
        { create: () => ({ error: vi.fn() }) } as any,
    )
    return { shells, detectShells, config }
}

afterEach(() => vi.useRealTimers())

describe('TauriShellProvider', () => {
    it('detects once for back-to-back lists', async () => {
        const { shells, detectShells } = provider()
        const [a, b] = await Promise.all([shells.provide(), shells.provide()])
        await shells.provide()
        expect(detectShells).toHaveBeenCalledTimes(1)
        expect(a.map(s => s.id)).toEqual(['bash'])
        // Callers get their own objects
        expect(a[0]).not.toBe(b[0])
    })

    it('detects again on focus, after the TTL, on invalidate() and when the setting changes', async () => {
        vi.useFakeTimers()
        const { shells, detectShells, config } = provider()
        await shells.provide()
        window.dispatchEvent(new Event('focus'))
        await shells.provide()
        expect(detectShells).toHaveBeenCalledTimes(2)
        vi.advanceTimersByTime(TauriShellProvider.CACHE_TTL_MS + 1)
        await shells.provide()
        expect(detectShells).toHaveBeenCalledTimes(3)
        shells.invalidate()
        await shells.provide()
        expect(detectShells).toHaveBeenCalledTimes(4)
        config.store.terminal.identification = 'other'
        await shells.provide()
        expect(detectShells).toHaveBeenCalledTimes(5)
    })

    it('does not keep a failed detection', async () => {
        const { shells, detectShells } = provider()
        detectShells.mockRejectedValueOnce(new Error('boom'))
        expect(await shells.provide()).toEqual([])
        expect((await shells.provide()).length).toBe(1)
        expect(detectShells).toHaveBeenCalledTimes(2)
    })
})
