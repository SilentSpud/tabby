import { afterEach, describe, expect, it, vi } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import { AsyncSubject, Subject } from 'rxjs'
import { TranslateService } from '../ui/i18n'
import { TabTransferService } from './tabTransfer.service'
import { SplitContainer } from '../components/splitTab.component'
import type { IncomingTabTransfer, TabTransfer, TabTransferResult } from '../api/tabTransfer'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function fakeTab (transfer: TabTransfer|null|Error) {
    return {
        title: 'tab',
        prepareTransfer: vi.fn(async () => {
            if (transfer instanceof Error) {
                throw transfer
            }
            return transfer
        }),
        destroy: vi.fn(),
    }
}

function fakeTransfer (): TabTransfer & { commit: any, cancel: any } {
    return { token: { type: 'app:test' }, commit: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) }
}

function setup (options: { incoming?: IncomingTabTransfer[], recover?: (token: any) => any } = {}) {
    const results = new Subject<TabTransferResult>()
    const incoming = new Subject<void>()
    const ready = new AsyncSubject<void>()
    const pending = [...options.incoming ?? []]
    const hostWindow = {
        supportsTabTransfer: true,
        incomingTabs$: incoming,
        tabTransferResult$: results,
        getTabTransferTargets: vi.fn(async () => []),
        findWindowAtCursor: vi.fn(async () => null as string|null),
        sendTab: vi.fn(async () => 7),
        cancelTabTransfer: vi.fn(async () => true),
        takeIncomingTabs: vi.fn(async () => pending.splice(0)),
        finishTabTransfer: vi.fn(async () => undefined),
        bringToFront: vi.fn(),
    }
    const app = {
        tabs: [] as any[],
        ready$: ready,
        selectTab: vi.fn(),
        openNewTabRaw: vi.fn(),
    }
    const tabRecovery = {
        decorateToken: (_tab: any, token: any) => ({ ...token, tabTitle: 'tab' }),
        recoverTab: vi.fn(async (token: any) => options.recover ? options.recover(token) : { type: 'X', inputs: { token } }),
    }
    const notifications = { info: vi.fn(), error: vi.fn() }
    const log = { create: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }
    const service = new TabTransferService(
        app as any, hostWindow as any, tabRecovery as any, notifications as any, new TranslateService(), log as any,
    )
    return { service, app, hostWindow, tabRecovery, notifications, results, incoming, ready, pending }
}

afterEach(() => {
    vi.useRealTimers()
})

describe('TabTransferService sending', () => {
    it('hands the token over, then lets go of the tab once the other window has it', async () => {
        const { service, app, hostWindow, results } = setup()
        const transfer = fakeTransfer()
        const tab = fakeTab(transfer)
        app.tabs = [tab, fakeTab(null)]
        hostWindow.sendTab.mockImplementation(async () => {
            // The answer may beat sendTab's own reply
            results.next({ id: 7, ok: true })
            return 7
        })
        expect(await service.moveTab(tab as any, 'window-2')).toBe(true)
        expect(app.selectTab).toHaveBeenCalledWith(tab)
        expect(hostWindow.sendTab).toHaveBeenCalledWith('window-2', { type: 'app:test', tabTitle: 'tab' })
        expect(transfer.commit).toHaveBeenCalled()
        expect(transfer.cancel).not.toHaveBeenCalled()
        expect(tab.destroy).toHaveBeenCalled()
    })

    it('resumes the tab when the other window fails', async () => {
        const { service, app, hostWindow, results, notifications } = setup()
        const transfer = fakeTransfer()
        const tab = fakeTab(transfer)
        app.tabs = [tab]
        const moving = service.moveTab(tab as any, null)
        await tick()
        expect(hostWindow.sendTab).toHaveBeenCalledWith(null, expect.anything())
        results.next({ id: 6, ok: true })
        results.next({ id: 7, ok: false, error: 'boom' })
        expect(await moving).toBe(false)
        expect(transfer.cancel).toHaveBeenCalled()
        expect(transfer.commit).not.toHaveBeenCalled()
        expect(tab.destroy).not.toHaveBeenCalled()
        expect(notifications.error).toHaveBeenCalledWith(expect.any(String), 'boom')
    })

    it('gives up after a timeout, unless the other window took the tab already', async () => {
        vi.useFakeTimers()
        const { service, app, hostWindow, results } = setup()
        const transfer = fakeTransfer()
        const tab = fakeTab(transfer)
        app.tabs = [tab]
        let moving = service.moveTab(tab as any, 'w')
        await vi.advanceTimersByTimeAsync(25000)
        expect(await moving).toBe(false)
        expect(transfer.cancel).toHaveBeenCalledTimes(1)

        hostWindow.cancelTabTransfer.mockResolvedValue(false)
        moving = service.moveTab(tab as any, 'w')
        await vi.advanceTimersByTimeAsync(25000)
        expect(transfer.commit).not.toHaveBeenCalled()
        results.next({ id: 7, ok: true })
        expect(await moving).toBe(true)
        expect(transfer.commit).toHaveBeenCalled()
    })

    it('tells why a tab cannot move, and sends nothing', async () => {
        const { service, app, hostWindow, notifications } = setup()
        const refusing = fakeTab(new Error('shared connection'))
        const tokenless = fakeTab(null)
        app.tabs = [refusing, tokenless]
        expect(await service.moveTab(refusing as any, 'w')).toBe(false)
        expect(await service.moveTab(tokenless as any, 'w')).toBe(false)
        expect(notifications.info).toHaveBeenCalledWith(expect.any(String), 'shared connection')
        expect(notifications.info).toHaveBeenCalledTimes(2)
        expect(hostWindow.sendTab).not.toHaveBeenCalled()
    })

    it('does not detach the only tab of a window into a new window', async () => {
        const { service, app, hostWindow } = setup()
        const tab = fakeTab(fakeTransfer())
        app.tabs = [tab]
        expect(await service.moveToWindowAtCursor(tab as any)).toBe(false)
        expect(tab.prepareTransfer).not.toHaveBeenCalled()
        hostWindow.findWindowAtCursor.mockResolvedValue('window-3')
        hostWindow.sendTab.mockImplementation(async () => 7)
        const moving = service.moveToWindowAtCursor(tab as any)
        await tick()
        expect(hostWindow.sendTab).toHaveBeenCalledWith('window-3', expect.anything())
        moving.catch(() => null)
    })
})

describe('TabTransferService receiving', () => {
    it('opens the tabs sent here once the app is ready, and reports back', async () => {
        const { app, hostWindow, ready, incoming, pending } = setup({
            incoming: [{ id: 1, source: 'main', token: { type: 'a' } }],
            recover: token => token.type === 'a' ? { type: 'A' } : null,
        })
        expect(hostWindow.takeIncomingTabs).not.toHaveBeenCalled()
        ready.next()
        ready.complete()
        await tick()
        expect(app.openNewTabRaw).toHaveBeenCalledWith({ type: 'A' })
        expect(hostWindow.finishTabTransfer).toHaveBeenCalledWith(1, true)

        pending.push({ id: 2, source: 'main', token: { type: 'b' } })
        incoming.next()
        await tick()
        expect(hostWindow.finishTabTransfer).toHaveBeenCalledWith(2, false, expect.any(String))
        expect(app.openNewTabRaw).toHaveBeenCalledTimes(1)
    })
})

describe('SplitContainer.serialize with transfers', () => {
    it('puts the panes\' transfer tokens in place of their recovery tokens', async () => {
        const a = { title: 'a' } as any
        const b = { title: 'b' } as any
        const inner = new SplitContainer()
        inner.children = [b]
        inner.ratios = [1]
        const root = new SplitContainer()
        root.children = [a, inner]
        root.ratios = [0.5, 0.5]
        const tabRecovery = {
            decorateToken: (tab: any, token: any) => ({ ...token, tabTitle: tab.title }),
            getFullRecoveryToken: vi.fn(async () => ({ type: 'recovery' })),
        }
        const transfers = new Map<any, TabTransfer>([
            [a, { token: { type: 'live-a' }, commit: async () => undefined, cancel: async () => undefined }],
            [b, { token: { type: 'live-b' }, commit: async () => undefined, cancel: async () => undefined }],
        ])
        const token = await root.serialize(tabRecovery as any, { includeState: true }, transfers)
        expect(token.children[0]).toEqual({ type: 'live-a', tabTitle: 'a' })
        expect(token.children[1].children[0]).toEqual({ type: 'live-b', tabTitle: 'b' })
        expect(tabRecovery.getFullRecoveryToken).not.toHaveBeenCalled()
    })
})
