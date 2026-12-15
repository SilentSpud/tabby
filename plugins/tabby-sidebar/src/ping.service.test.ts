import { describe, expect, it, vi } from 'vitest'
import { createEffect, createRoot, flush } from 'solid-js'
import { ConfigService } from 'tabby-core'
import { SidebarPlusPingService } from './ping.service'
import { SSHTabComponent } from './host'

function service (seconds: number) {
    const config = { store: { sidebarPlus: { pingIntervalSeconds: seconds } } } as unknown as ConfigService
    return new SidebarPlusPingService(config)
}

function tab (ping: (timeoutMs?: number) => Promise<number>) {
    const openSFTP = vi.fn()
    return { t: { sshSession: { ping: vi.fn(ping), openSFTP } } as unknown as SSHTabComponent, openSFTP }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('SidebarPlusPingService', () => {
    it('colours the dot from ssh_ping, never touching SFTP', async () => {
        const s = service(5)
        const fast = tab(async () => 12.4)
        const slow = tab(async () => 300)
        s.poll([fast.t, slow.t])
        await settle()
        expect(s.state(fast.t)).toBe('good')
        expect(s.latencyMs(fast.t)).toBe(12)
        expect(s.state(slow.t)).toBe('poor')
        expect(fast.openSFTP).not.toHaveBeenCalled()
        // The timeout is the interval, capped at 10 s
        expect(fast.t.sshSession!.ping).toHaveBeenCalledWith(5000)
    })

    it('drops the figure when the server stops answering', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
        const s = service(1)
        let answer: () => Promise<number> = async () => 20
        const t = tab(() => answer()).t
        s.poll([t])
        await settle()
        expect(s.state(t)).toBe('good')
        answer = async () => { throw Object.assign(new Error('The server did not answer in time'), { kind: 'timeout' }) }
        now.mockReturnValue(3_000)
        s.poll([t])
        await settle()
        expect(s.state(t)).toBe('unknown')
        expect(s.latencyMs(t)).toBeNull()
        now.mockRestore()
    })

    it('does not probe while switched off, or twice at once', async () => {
        const off = service(0)
        const t = tab(async () => 5)
        off.poll([t.t])
        expect(t.t.sshSession!.ping).not.toHaveBeenCalled()

        const on = service(30)
        let release!: (ms: number) => void
        const pending = tab(() => new Promise(resolve => { release = resolve }))
        on.poll([pending.t])
        on.poll([pending.t])
        expect(pending.t.sshSession!.ping).toHaveBeenCalledTimes(1)
        release(7)
        await settle()
        expect(on.latencyMs(pending.t)).toBe(7)
    })

    it('re-renders a dot only when its figure changes', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
        const s = service(1)
        let ms = 20
        const t = tab(async () => ms).t
        const seen: (number|null)[] = []
        const dispose = createRoot(d => {
            createEffect(() => s.latencyMs(t), v => { seen.push(v) })
            return d
        })
        flush()
        s.poll([t])
        await settle()
        flush()
        now.mockReturnValue(3_000)
        s.poll([t])
        await settle()
        flush()
        ms = 40
        now.mockReturnValue(5_000)
        s.poll([t])
        await settle()
        flush()
        expect(seen).toEqual([null, 20, 40])
        dispose()
        now.mockRestore()
    })
})
