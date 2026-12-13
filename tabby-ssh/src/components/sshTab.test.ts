import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { Version } from 'tabby-core'
import { SSHTabComponent } from './sshTab.component'

/** A tab with just what the connect / reconnect-offer path touches (the constructor needs the whole app) */
function fakeTab (behaviorOnSessionEnd: string) {
    const tab = Object.create(SSHTabComponent.prototype) as SSHTabComponent
    const input$ = new Subject<Uint8Array>()
    Object.assign(tab, {
        sshState: new Version('ssh-tab-test'),
        _reconnectDialogMessage: null,
        lastConnectError: null,
        reconnectOffered: false,
        isDisconnectedByHand: false,
        session: null,
        profile: { behaviorOnSessionEnd, options: { host: 'h' } },
        translate: { instant: (s: string) => s },
        write: vi.fn(),
        frontend: { input$, focus: vi.fn() },
        initializeSessionMaybeMultiplex: vi.fn(async () => {
            throw new Error('Connection refused')
        }),
    })
    const reconnect = vi.fn(async () => undefined)
    ;(tab as any).reconnect = reconnect
    return { tab, input$, reconnect }
}

describe('SSHTabComponent connect failures', () => {
    it('offers a reconnect with the error instead of leaving a dead tab', async () => {
        const { tab, input$, reconnect } = fakeTab('reconnect')
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        await tab.initializeSession()
        errors.mockRestore()

        expect(tab.reconnectDialogMessage).toBe('Connection refused')
        // never reconnects on its own, even with behaviorOnSessionEnd: 'reconnect'
        expect(reconnect).not.toHaveBeenCalled()
        // a key in the terminal still reconnects, once
        input$.next(new Uint8Array([13]))
        input$.next(new Uint8Array([13]))
        expect(reconnect).toHaveBeenCalledTimes(1)
    })

    it('offers only once per attempt, and a new attempt starts clean', async () => {
        const { tab } = fakeTab('keep')
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        await tab.initializeSession()
        tab.dismissReconnectDialog()
        expect(tab.reconnectDialogMessage).toBeNull()
        tab.offerReconnection()
        expect(tab.reconnectDialogMessage).toBeNull()

        await tab.initializeSession()
        errors.mockRestore()
        expect(tab.reconnectDialogMessage).toBe('Connection refused')
    })

    it('says the session closed when it ends without an error', () => {
        const { tab } = fakeTab('keep')
        tab.offerReconnection()
        expect(tab.reconnectDialogMessage).toBe('The session was closed')
    })
})
