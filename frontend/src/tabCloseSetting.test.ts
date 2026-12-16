import { describe, expect, it, vi } from 'vitest'
import { TelnetTabComponent } from '../../plugins/tabby-telnet/src/components/telnetTab.component'
import { WebSocketTabComponent } from '../../plugins/tabby-websocket/src/components/webSocketTab.component'

// canClose runs against a stand-in: building a real tab needs a session and a terminal
function fakeTab (confirmTabClose: boolean, response: number) {
    const showMessageBox = vi.fn(async () => ({ response }))
    return {
        config: { store: { appearance: { confirmTabClose } } },
        session: { open: true },
        platform: { showMessageBox },
        translate: { instant: (key: string) => key },
        profile: { options: { host: 'example' } },
        showMessageBox,
    }
}

describe('"Ask before closing a tab" on connections', () => {
    it('closes connected Telnet and WebSocket tabs without asking when off', async () => {
        for (const Tab of [TelnetTabComponent, WebSocketTabComponent]) {
            const off = fakeTab(false, 0)
            expect(await Tab.prototype.canClose.call(off as any)).toBe(true)
            expect(off.showMessageBox).not.toHaveBeenCalled()

            const on = Object.assign(fakeTab(true, 0), { confirmDisconnect: vi.fn(async () => 'confirmed' as const) })
            expect(await Tab.prototype.canClose.call(on as any)).toBe('confirmed')
            expect(on.confirmDisconnect).toHaveBeenCalledOnce()
        }
    })
})
