import { describe, expect, it } from 'vitest'
import {
    SIDE_TAB_KEY_STEP, SIDE_TAB_KEY_STEP_LARGE, SIDE_TAB_MAX_WIDTH, SIDE_TAB_MIN_WIDTH,
    clampSideTabWidth, dragSideTabWidth, keySideTabWidth, maxSideTabWidth, parseSideTabWidth,
} from './sideTabWidth'

describe('side tab bar width', () => {
    it('clamps to the fixed bounds in a wide window', () => {
        expect(clampSideTabWidth(10, 2000)).toBe(SIDE_TAB_MIN_WIDTH)
        expect(clampSideTabWidth(5000, 2000)).toBe(SIDE_TAB_MAX_WIDTH)
        expect(clampSideTabWidth(250.4, 2000)).toBe(250)
        expect(clampSideTabWidth(5000)).toBe(SIDE_TAB_MAX_WIDTH)
    })

    it('leaves the tab content room in narrow windows', () => {
        expect(maxSideTabWidth(1000)).toBe(600)
        expect(maxSideTabWidth(350)).toBe(230)
        // Under 240 px the bar may still take half
        expect(maxSideTabWidth(220)).toBe(120)
        expect(maxSideTabWidth(180)).toBe(120)
        expect(clampSideTabWidth(400, 350)).toBe(230)
    })

    it('reads back only stored widths inside the bounds', () => {
        expect(parseSideTabWidth(240)).toBe(240)
        expect(parseSideTabWidth('300')).toBe(300)
        expect(parseSideTabWidth(SIDE_TAB_MIN_WIDTH)).toBe(SIDE_TAB_MIN_WIDTH)
        expect(parseSideTabWidth(SIDE_TAB_MAX_WIDTH)).toBe(SIDE_TAB_MAX_WIDTH)
        for (const value of [null, undefined, '', 'bad', NaN, Infinity, -1, 0, 119, 601, {}, true]) {
            expect(parseSideTabWidth(value)).toBeNull()
        }
    })

    it('mirrors the drag direction for a right-hand bar', () => {
        expect(dragSideTabWidth(200, 150, 'left', 1000)).toBe(350)
        expect(dragSideTabWidth(200, -150, 'right', 1000)).toBe(350)
        expect(dragSideTabWidth(200, -1000, 'left', 1000)).toBe(SIDE_TAB_MIN_WIDTH)
        expect(dragSideTabWidth(200, 2000, 'left', 350)).toBe(230)
    })

    it('steps with the arrow keys toward the content edge', () => {
        const key = (key: string, shiftKey = false) => ({ key, shiftKey })
        expect(keySideTabWidth(200, key('ArrowRight'), 'left', 1000)).toBe(200 + SIDE_TAB_KEY_STEP)
        expect(keySideTabWidth(200, key('ArrowLeft'), 'left', 1000)).toBe(200 - SIDE_TAB_KEY_STEP)
        expect(keySideTabWidth(200, key('ArrowLeft'), 'right', 1000)).toBe(200 + SIDE_TAB_KEY_STEP)
        expect(keySideTabWidth(200, key('ArrowRight', true), 'left', 1000)).toBe(200 + SIDE_TAB_KEY_STEP_LARGE)
        expect(keySideTabWidth(595, key('ArrowRight'), 'left', 1000)).toBe(SIDE_TAB_MAX_WIDTH)
        expect(keySideTabWidth(200, key('Home'), 'left', 1000)).toBe(SIDE_TAB_MIN_WIDTH)
        expect(keySideTabWidth(200, key('End'), 'left', 350)).toBe(230)
        expect(keySideTabWidth(200, key('Enter'), 'left', 1000)).toBeNull()
    })
})
