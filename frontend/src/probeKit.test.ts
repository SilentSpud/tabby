import { describe, expect, it, vi } from 'vitest'
import { Backend, Injector } from 'tabby-core'
import { bufferText, poll, readProbeEnv, waitFor } from './probeKit'
import { runProbes } from './probes'

describe('probeKit', () => {
    it('poll returns the first truthy value, or null on timeout', async () => {
        let n = 0
        expect(await poll(() => ++n >= 3 && n, 1000)).toBe(3)
        expect(await poll(async () => 'async', 1000)).toBe('async')
        expect(await poll(() => false, 60)).toBeNull()
    })

    it('waitFor throws with what it waited for', async () => {
        expect(await waitFor('x', () => 'ok', 100)).toBe('ok')
        await expect(waitFor('the thing', () => null, 60)).rejects.toThrow('Timed out waiting for the thing')
    })

    it('bufferText reads an xterm buffer and tolerates other tabs', () => {
        const lines = ['$ echo hi', 'hi  ', '', '']
        const tab = { frontend: { xterm: { buffer: { active: {
            length: lines.length,
            getLine: (i: number) => ({ translateToString: (trim: boolean) => trim ? lines[i].trimEnd() : lines[i] }),
        } } } } }
        expect(bufferText(tab)).toBe('$ echo hi\nhi')
        expect(bufferText({})).toBe('')
        expect(bufferText(undefined)).toBe('')
    })

    it('readProbeEnv falls back to an empty environment', async () => {
        const backend = { system: { envVars: () => Promise.reject(new Error('no')) } } as unknown as Backend
        expect(await readProbeEnv(backend)).toEqual({})
    })

    it('runProbes loads no probe without its variable, and reads the environment once', async () => {
        const envVars = vi.fn(async () => ({ PATH: '/bin' }))
        const injector = Injector.create({ providers: [{ provide: Backend, useValue: { system: { envVars } } }] })
        await runProbes(injector)
        expect(envVars).toHaveBeenCalledTimes(1)
    })
})
