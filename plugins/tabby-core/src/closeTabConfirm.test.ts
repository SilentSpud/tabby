import { describe, expect, it } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import { AppService } from './services/app.service'
import { SplitTabComponent } from './components/splitTab.component'
import { canCloseTabs, type TabCloseContext, type TabCloseResult } from './tabClose'
import { TranslateService } from './ui/i18n'
import { Version } from './reactive'

const CLOSE = 0
const CANCEL = 1

interface FakeTab {
    title: string
    customTitle: string
    answer: TabCloseResult
    effectivelyPinned: boolean
    askedToClose: number
    destroyed: boolean
    panes?: FakeTab[]
    canClose: (context?: TabCloseContext) => Promise<TabCloseResult>
    destroy: () => void
}

function makeTab (title: string, props: Partial<FakeTab> = {}, proto: object = Object.prototype): FakeTab {
    // Own data properties, so a split's prototype setters (which need the whole tab) stay out of it
    const own = (x: object) => Object.fromEntries(Object.entries(x).map(([k, value]) => [k, { value, writable: true, enumerable: true }]))
    return Object.create(proto, own({
        title, customTitle: '', answer: true, effectivelyPinned: false, askedToClose: 0, destroyed: false,
        async canClose (this: FakeTab) {
            this.askedToClose++
            return this.answer
        },
        destroy (this: FakeTab) {
            this.destroyed = true
        },
        ...props,
    }))
}

/** A split, so `getParentTab` (which checks `instanceof`) finds it */
function makeSplit (title: string, panes: FakeTab[]): FakeTab {
    return makeTab(title, { panes, getAllTabs: () => panes } as any, SplitTabComponent.prototype)
}

/** An AppService with just what the close paths touch (the constructor needs the whole app) */
function fixture ({ confirmTabClose, respond = () => CLOSE, tabs }: {
    confirmTabClose: boolean
    respond?: () => number | Promise<number>
    tabs: FakeTab[]
}) {
    const dialogs: any[] = []
    const app = Object.create(AppService.prototype) as AppService
    Object.assign(app, {
        _tabs: tabs,
        version: new Version('close-tab-test'),
        closingTabs: new Set(),
        closedTabsStack: [],
        config: { store: { appearance: { confirmTabClose } } },
        tabRecovery: { getFullRecoveryToken: async (tab: any) => ({ tab }) },
        translate: new TranslateService(),
        platform: {
            showMessageBox: async (options: any) => {
                dialogs.push(options)
                return { response: await respond() }
            },
        },
    })
    const a = app as any
    return {
        app,
        a,
        dialogs,
        messages: () => dialogs.map(x => x.message),
        open: () => tabs.filter(x => !x.destroyed).map(x => x.title),
    }
}

const settled = () => new Promise(resolve => setTimeout(resolve))

describe('ask before closing a tab', () => {
    it('does not ask unless the option is on', async () => {
        const f = fixture({ confirmTabClose: false, tabs: [makeTab('a'), makeTab('b'), makeTab('c')] })
        await f.app.closeTab(f.app.tabs[0], true)
        await f.app.closeTabs(f.app.tabs.slice(1))
        await settled()
        expect(f.messages()).toEqual([])
        expect(f.open()).toEqual([])
    })

    it('asks about the tab by name, and Cancel keeps it open', async () => {
        let response = CANCEL
        const f = fixture({ confirmTabClose: true, respond: () => response, tabs: [makeTab('htop')] })
        await f.app.closeTab(f.app.tabs[0], true)
        expect(f.messages()).toEqual(['Close "htop"?'])
        expect(f.dialogs[0].buttons).toEqual(['Close', 'Cancel'])
        expect(f.dialogs[0].cancelId).toBe(CANCEL)
        expect(f.open()).toEqual(['htop'])

        response = CLOSE
        await f.app.closeTab(f.app.tabs[0], true)
        expect(f.dialogs).toHaveLength(2)
        expect(f.open()).toEqual([])
    })

    it('does not ask again about a tab that asked on its own, or refuses to close', async () => {
        const f = fixture({ confirmTabClose: true, tabs: [makeTab('vim', { answer: 'confirmed' }), makeTab('busy', { answer: false })] })
        await f.app.closeTab(f.app.tabs[0], true)
        await f.app.closeTab(f.app.tabs[1], true)
        expect(f.messages()).toEqual([])
        expect(f.open()).toEqual(['busy'])
    })

    it('does not ask on internal closes such as restarting a tab', async () => {
        const f = fixture({ confirmTabClose: true, tabs: [makeTab('a')] })
        await f.app.closeTab(f.app.tabs[0], false, true)
        expect(f.messages()).toEqual([])
        expect(f.open()).toEqual([])
    })

    it('does not ask again while the tab is closing', async () => {
        let answer!: (x: number) => void
        let saved!: () => void
        const f = fixture({ confirmTabClose: true, respond: () => new Promise(resolve => { answer = resolve }), tabs: [makeTab('a')] })
        f.a.tabRecovery.getFullRecoveryToken = () => new Promise(resolve => { saved = () => resolve({}) })
        const close = async () => { f.app.closeTab(f.app.tabs[0], true); await settled() }

        await close()
        await close()
        expect(f.dialogs).toHaveLength(1)
        answer(CANCEL)
        await settled()

        await close()
        expect(f.dialogs).toHaveLength(2)
        answer(CLOSE)
        await settled()
        await close()
        expect(f.dialogs).toHaveLength(2)
        saved()
        await settled()
        expect(f.open()).toEqual([])
        expect(f.a.closedTabsStack).toHaveLength(1)
        expect(f.a.closingTabs.size).toBe(0)
    })

    it('does not keep a tab for reopening that went away while the question was open', async () => {
        let answer!: (x: number) => void
        const f = fixture({ confirmTabClose: true, respond: () => new Promise(resolve => { answer = resolve }), tabs: [makeTab('a')] })
        const closing = f.app.closeTab(f.app.tabs[0], true)
        await settled()
        f.app.tabs = []
        answer(CLOSE)
        await closing
        expect(f.a.closedTabsStack).toEqual([])
    })

    it('lets a repeated close reach the tab each time with the option off, as before', async () => {
        const f = fixture({ confirmTabClose: false, tabs: [makeTab('busy', { answer: false })] })
        const tab = f.app.tabs[0] as unknown as FakeTab
        await Promise.all([f.app.closeTab(f.app.tabs[0], true), f.app.closeTab(f.app.tabs[0], true)])
        expect(tab.askedToClose).toBe(2)
    })

    it('asks once for several tabs, counts only those that will close, and lets each object', async () => {
        const tabs = [makeTab('a'), makeTab('pinned', { effectivelyPinned: true }), makeTab('b'), makeTab('busy', { answer: false })]
        const f = fixture({ confirmTabClose: true, tabs })
        await f.app.closeTabs(f.app.tabs)
        await settled()
        expect(f.messages()).toEqual(['Close 3 tabs?'])
        expect(f.open()).toEqual(['pinned', 'busy'])
    })

    it('asks the tabs of a multi-tab close one at a time, sharing "Disconnect all"', async () => {
        let open = 0
        let overlapped = false
        const contexts: unknown[] = []
        const remote = (title: string) => makeTab(title, {
            async canClose (this: FakeTab, context?: TabCloseContext) {
                contexts.push(context)
                overlapped ||= open > 0
                open++
                await settled()
                open--
                if (!context!.disconnectAll) {
                    this.askedToClose++
                    context!.disconnectAll = true
                }
                return 'confirmed'
            },
        } as any)
        const tabs = [remote('a'), remote('b'), remote('c')]
        const f = fixture({ confirmTabClose: false, tabs })
        await f.app.closeTabs(f.app.tabs)
        expect(overlapped).toBe(false)
        expect(tabs.map(x => x.askedToClose)).toEqual([1, 0, 0])
        expect(new Set(contexts).size).toBe(1)
        expect(f.open()).toEqual([])
    })

    it('closes none of several tabs on Cancel, and asks about one tab by name', async () => {
        const f = fixture({ confirmTabClose: true, respond: () => CANCEL, tabs: [makeTab('a'), makeTab('b')] })
        await f.app.closeTabs(f.app.tabs)
        await f.app.closeTabs(f.app.tabs.slice(1))
        await f.app.closeTabs([])
        await settled()
        expect(f.messages()).toEqual(['Close 2 tabs?', 'Close "b"?'])
        expect(f.open()).toEqual(['a', 'b'])
    })

    it('asks on closing a pane only when that closes the tab', async () => {
        const panes = [makeTab('left'), makeTab('right'), makeTab('only')]
        const tabs = [makeSplit('split', panes.slice(0, 2)), makeSplit('single', panes.slice(2)), makeTab('settings')]

        const on = fixture({ confirmTabClose: true, respond: () => CANCEL, tabs })
        await on.app.closePane(panes[0] as any)
        await on.app.closePane(panes[2] as any)
        await on.app.closePane(tabs[2] as any)
        expect(on.messages()).toEqual(['Close "single"?', 'Close "settings"?'])
        expect(panes.map(x => x.destroyed)).toEqual([true, false, false])

        const off = fixture({ confirmTabClose: false, tabs })
        await off.app.closePane(panes[2] as any)
        expect(off.messages()).toEqual([])
        expect(panes[2].destroyed).toBe(true)
        expect(panes[2].askedToClose).toBe(0)
    })

    it('counts a split as confirmed once any of its panes has asked', async () => {
        const answers = (xs: TabCloseResult[]) => canCloseTabs(xs.map(answer => ({ canClose: async () => answer })))
        expect(await answers([])).toBe(true)
        expect(await answers([true, true])).toBe(true)
        expect(await answers([true, 'confirmed'])).toBe('confirmed')
        expect(await answers(['confirmed', false])).toBe(false)
    })
})
