import { describe, expect, it } from 'vitest'
import { ZModemWriteBudget, ZModemWriteBuffer } from './zmodemWriteBuffer'

function deferred () {
    let resolve!: () => void
    const promise = new Promise<void>(r => { resolve = r })
    return { promise, resolve }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('ZModemWriteBuffer', () => {
    it('batches chunks in order and flushes the last partial batch', async () => {
        const written: number[][] = []
        const budget = new ZModemWriteBudget(32)
        const writer = new ZModemWriteBuffer(async data => { written.push([...data]) }, budget, 8)
        writer.push([1, 2, 3])
        writer.push(new Uint8Array([4, 5, 6, 7, 8, 9, 10]))
        await writer.finish()
        expect(written).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9, 10]])
        expect(budget.used).toBe(0)
    })

    it('copies input, so the producer may reuse its array', async () => {
        const written: number[] = []
        const writer = new ZModemWriteBuffer(async data => { written.push(...data) }, new ZModemWriteBudget(16), 8)
        const chunk = new Uint8Array([1, 2, 3])
        writer.push(chunk)
        chunk.fill(9)
        await writer.finish()
        expect(written).toEqual([1, 2, 3])
    })

    it('throws once queued and in-flight data reach the limit', async () => {
        const blocked = deferred()
        const budget = new ZModemWriteBudget(16)
        let writes = 0
        const writer = new ZModemWriteBuffer(async () => { writes++; await blocked.promise }, budget, 8)
        writer.push(new Uint8Array(16))
        expect(budget.used).toBe(16)
        expect(() => writer.push([1])).toThrow(/cannot keep up/)

        writer.abort(new Error('overflow'))
        expect(budget.used).toBe(8) // the batch being written is released when its write ends
        await expect(writer.failed).rejects.toThrow('overflow')
        blocked.resolve()
        await tick()
        expect(writes).toBe(1)
        expect(budget.used).toBe(0)
    })

    it('shares the limit between files', () => {
        const budget = new ZModemWriteBudget(16)
        const make = () => new ZModemWriteBuffer(async () => undefined, budget, 8)
        const [a, b, c] = [make(), make(), make()]
        a.push([1])
        b.push([2])
        expect(() => c.push([3])).toThrow(/cannot keep up/)
        a.abort(new Error('x'))
        b.abort(new Error('x'))
        expect(budget.used).toBe(0)
    })

    it('rejects on a write error and drops what is queued', async () => {
        const budget = new ZModemWriteBudget(64)
        let writes = 0
        const writer = new ZModemWriteBuffer(async () => { writes++; throw new Error('disk full') }, budget, 8)
        writer.push(new Uint8Array(30))
        await expect(writer.failed).rejects.toThrow('disk full')
        await expect(writer.finish()).rejects.toThrow('disk full')
        expect(() => writer.push([1])).toThrow('disk full')
        expect(writes).toBe(1)
        expect(budget.used).toBe(0)
    })

    it('handles a sink that throws synchronously', async () => {
        const budget = new ZModemWriteBudget(32)
        const writer = new ZModemWriteBuffer(() => { throw new Error('sync') }, budget, 8)
        expect(() => writer.push(new Uint8Array(24))).toThrow('sync')
        await expect(writer.failed).rejects.toThrow('sync')
        expect(budget.used).toBe(0)
    })
})
