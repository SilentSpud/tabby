import { describe, expect, it } from 'vitest'
import { WheelStepDamper } from './hotkeys.util'

describe('WheelStepDamper', () => {
    it('steps on every notch of a mouse wheel', () => {
        const damper = new WheelStepDamper()
        expect([0, 150, 300].map(t => damper.step('Ctrl-WheelUp', { deltaY: -100 }, t))).toEqual([true, true, true])
    })

    it('counts line and page deltas as pixels', () => {
        const damper = new WheelStepDamper()
        damper.step('Ctrl-WheelUp', { deltaY: -1, deltaMode: 1 }, 0)
        expect(damper.step('Ctrl-WheelUp', { deltaY: -3, deltaMode: 1 }, 200)).toBe(true)
        expect(damper.step('Ctrl-WheelUp', { deltaY: -1, deltaMode: 2 }, 400)).toBe(true)
    })

    it('waits for a notch worth of trackpad movement after the first event', () => {
        const damper = new WheelStepDamper()
        expect(damper.step('Ctrl-WheelUp', { deltaY: -2 }, 0)).toBe(true)
        const steps = Array.from({ length: 100 }, (_, i) => damper.step('Ctrl-WheelUp', { deltaY: -2 }, 10 + i * 10))
        // 200 px over a second
        expect(steps.filter(x => x).length).toBe(4)
    })

    it('limits the step rate however fast the wheel moves', () => {
        const damper = new WheelStepDamper()
        const steps = Array.from({ length: 60 }, (_, i) => damper.step('Ctrl-WheelDown', { deltaY: 200 }, i * 10))
        expect(steps.filter(x => x).length).toBe(5)
    })

    it('starts over when the direction changes or the wheel pauses', () => {
        const damper = new WheelStepDamper()
        damper.step('Ctrl-WheelUp', { deltaY: -2 }, 0)
        expect(damper.step('Ctrl-WheelDown', { deltaY: 2 }, 10)).toBe(true)
        expect(damper.step('Ctrl-WheelDown', { deltaY: 2 }, 20)).toBe(false)
        expect(damper.step('Ctrl-WheelDown', { deltaY: 2 }, 400)).toBe(true)
    })
})
