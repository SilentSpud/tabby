import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { computeDockBounds, monitorId, toLogical } from '../src/dockGeometry'

describe('docking geometry', () => {
    const workArea = { x: 0, y: 25, width: 1000, height: 775 }

    it('docks to the top', () => {
        assert.deepEqual(computeDockBounds('top', workArea, 0.5, 1, [200, 100]), { x: 0, y: 25, width: 1000, height: 388 })
    })

    it('docks to the right with spacing', () => {
        assert.deepEqual(computeDockBounds('right', workArea, 0.3, 0.5, [200, 100]), { x: 700, y: 219, width: 300, height: 388 })
    })

    it('honours the minimum size', () => {
        assert.equal(computeDockBounds('left', workArea, 0.01, 1, [200, 100]).width, 200)
    })

    it('converts physical rects and derives stable ids', () => {
        assert.deepEqual(toLogical({ position: { x: 200, y: 100 }, size: { width: 400, height: 300 } }, 2), { x: 100, y: 50, width: 200, height: 150 })
        const a = monitorId({ name: 'DELL', position: { x: 0, y: 0 } })
        assert.equal(a, monitorId({ name: 'DELL', position: { x: 0, y: 0 } }))
        assert.notEqual(a, monitorId({ name: 'DELL', position: { x: 1920, y: 0 } }))
    })
})
