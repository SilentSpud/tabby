import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mapMessageBoxButtons, resolveMessageBoxResult } from '../src/messageBox'
import { computeDockBounds, monitorId, toLogical } from '../src/dockGeometry'

describe('message box buttons', () => {
    it('maps two buttons to ok/cancel', () => {
        const options = { type: 'warning' as const, message: 'm', buttons: ['Open', 'Cancel'], defaultId: 0, cancelId: 1 }
        const mapped = mapMessageBoxButtons(options)
        assert.deepEqual(mapped.buttons, { ok: 'Open', cancel: 'Cancel' })
        assert.equal(resolveMessageBoxResult(options, mapped, 'Open'), 0)
        assert.equal(resolveMessageBoxResult(options, mapped, 'Cancel'), 1)
        assert.equal(resolveMessageBoxResult(options, mapped, 'Ok'), 0)
    })

    it('maps three buttons to yes/no/cancel keeping the cancel button', () => {
        const options = { type: 'warning' as const, message: 'm', buttons: ['Cancel', 'Save', 'Discard'], defaultId: 1, cancelId: 0 }
        const mapped = mapMessageBoxButtons(options)
        assert.deepEqual(mapped.buttons, { yes: 'Save', no: 'Discard', cancel: 'Cancel' })
        assert.equal(resolveMessageBoxResult(options, mapped, 'Discard'), 2)
        assert.equal(resolveMessageBoxResult(options, mapped, 'Cancel'), 0)
    })

    it('drops extra buttons but keeps default and cancel', () => {
        const options = { type: 'error' as const, message: 'm', buttons: ['A', 'B', 'C', 'D'], defaultId: 2, cancelId: 3 }
        const mapped = mapMessageBoxButtons(options)
        assert.deepEqual(mapped.indices, [0, 2, 3])
        assert.equal(resolveMessageBoxResult(options, mapped, 'C'), 2)
        assert.equal(resolveMessageBoxResult(options, mapped, 'unknown'), 3)
    })

    it('single button', () => {
        const options = { type: 'error' as const, message: 'm', buttons: ['OK'] }
        const mapped = mapMessageBoxButtons(options)
        assert.equal(resolveMessageBoxResult(options, mapped, 'OK'), 0)
    })
})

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
