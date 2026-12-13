import { describe, expect, it } from 'vitest'
import { MAX_WEBGL_RECOVERY_ATTEMPTS, WEBGL_RECOVERY_WINDOW_MS, WebglRecoveryBudget } from './webglRecoveryBudget'

function budget () {
    let now = 0
    return {
        budget: new WebglRecoveryBudget(MAX_WEBGL_RECOVERY_ATTEMPTS, WEBGL_RECOVERY_WINDOW_MS, () => now),
        at: (t: number) => { now = t },
    }
}

describe('WebglRecoveryBudget', () => {
    it('allows the configured attempts within the window', () => {
        const { budget: b } = budget()
        for (let i = 0; i < MAX_WEBGL_RECOVERY_ATTEMPTS; i++) {
            expect(b.trySpend()).toBe(true)
        }
        expect(b.trySpend()).toBe(false)
    })

    it('re-arms once the attempts age out', () => {
        const { budget: b, at } = budget()
        b.trySpend()
        b.trySpend()
        b.trySpend()
        at(WEBGL_RECOVERY_WINDOW_MS - 1)
        expect(b.trySpend()).toBe(false)
        at(WEBGL_RECOVERY_WINDOW_MS + 1)
        expect(b.trySpend()).toBe(true)
    })

    it('frees only the attempts that aged out', () => {
        const { budget: b, at } = budget()
        b.trySpend()
        at(300_000)
        b.trySpend()
        at(310_000)
        b.trySpend()
        at(WEBGL_RECOVERY_WINDOW_MS + 1)
        expect(b.trySpend()).toBe(true)
        expect(b.trySpend()).toBe(false)
    })

    it('does not count refused attempts', () => {
        const { budget: b, at } = budget()
        b.trySpend()
        b.trySpend()
        b.trySpend()
        for (let t = 1; t < 10; t++) {
            at(t * 60_000)
            expect(b.trySpend()).toBe(false)
        }
        at(WEBGL_RECOVERY_WINDOW_MS + 1)
        expect(b.trySpend()).toBe(true)
    })
})
