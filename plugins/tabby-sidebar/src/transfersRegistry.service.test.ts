import { afterEach, describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { SidebarPlusTransfersService } from './transfersRegistry.service'

function transfer (name: string, size: number) {
    let done = 0
    let cancelled = false
    return {
        getName: () => name,
        getSize: () => size,
        getCompletedBytes: () => done,
        isComplete: () => done >= size,
        isCancelled: () => cancelled,
        cancel: vi.fn(() => { cancelled = true }),
        advance: (bytes: number) => { done += bytes },
    }
}

function setup () {
    const started = new Subject<any>()
    const config: any = { store: { sidebarPlus: {} } }
    const translate: any = { instant: (s: string, p?: Record<string, number>) => s.replace('{count}', String(p?.count ?? '')) }
    const service = new SidebarPlusTransfersService({ fileTransferStarted$: started } as any, config, translate)
    return { service, started }
}

afterEach(() => {
    vi.useRealTimers()
})

describe('SidebarPlusTransfersService', () => {
    it('publishes a new entry when its figures move, and keeps a finished one', () => {
        vi.useFakeTimers()
        const { service, started } = setup()
        const a = transfer('a.bin', 100)
        const b = transfer('b.bin', 100)
        started.next(a)
        started.next(b)
        expect(service.entries.map(e => e.name)).toEqual(['b.bin', 'a.bin'])
        expect(service.summary).toBe('2 running')

        a.advance(100)
        b.advance(50)
        vi.advanceTimersByTime(500)
        const [running, finished] = service.entries
        expect(finished).toMatchObject({ name: 'a.bin', state: 'done', percent: 100 })
        expect(running).toMatchObject({ name: 'b.bin', state: 'active', percent: 50 })

        b.advance(10)
        vi.advanceTimersByTime(500)
        expect(service.entries[1]).toBe(finished)
        expect(service.entries[0]).not.toBe(running)
        expect(service.entries[0].percent).toBe(60)
    })

    it('cancels a running entry it removes, and clears the badge', () => {
        const { service, started } = setup()
        const a = transfer('a.bin', 100)
        started.next(a)
        service.remove(service.entries[0])
        expect(a.cancel).toHaveBeenCalled()
        expect(service.entries).toEqual([])
        expect(service.summary).toBe('0')
        expect(service.activeCount).toBe(0)
    })
})
