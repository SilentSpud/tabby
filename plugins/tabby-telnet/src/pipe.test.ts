import { describe, expect, it } from 'vitest'
import { Platform } from 'tabby-core'
import { TelnetProfilesService } from './profiles'
import { telnetTarget, type TelnetProfile } from './session'

const translate = { instant: (s: string) => s } as any

function service (platform: Platform) {
    return new TelnetProfilesService(translate, { platform } as any)
}

function profile (options: Partial<TelnetProfile['options']>): TelnetProfile {
    return { type: 'telnet', name: 'x', options: { host: 'h', port: 2323, ...options } } as any
}

describe('telnet pipe target', () => {
    it('connects to the pipe path only when the transport is a pipe', () => {
        expect(telnetTarget(profile({}).options)).toEqual({ host: 'h', port: 2323 })
        expect(telnetTarget(profile({ transport: 'pipe', pipePath: '\\\\.\\pipe\\com1' }).options))
            .toEqual({ path: '\\\\.\\pipe\\com1' })
    })

    it('describes pipe profiles by path and keeps them out of quick connect', () => {
        const s = service(Platform.Windows)
        const p = profile({ transport: 'pipe', pipePath: '/tmp/qemu.sock' })
        expect(s.getDescription(p)).toBe('/tmp/qemu.sock')
        expect(s.intoQuickConnectString(p)).toBeNull()
        expect(s.getDescription(profile({}))).toBe('h:2323')
    })

    it('offers the pipe template on the desktop only', async () => {
        const ids = async (platform: Platform) => (await service(platform).getBuiltinProfiles()).map(x => x.id)
        expect(await ids(Platform.Windows)).toContain('pipe:template')
        expect(await ids(Platform.Linux)).toContain('pipe:template')
        expect(await ids(Platform.Web)).not.toContain('pipe:template')
        const win = (await service(Platform.Windows).getBuiltinProfiles()).find(x => x.id === 'pipe:template')!
        expect(win.options?.pipePath).toBe('\\\\.\\pipe\\com1')
    })
})
