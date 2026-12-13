import { describe, expect, it } from 'vitest'
import type { BaseTabComponent } from './baseTab.component'
import { tabCloseButtonClicks, type TabCloseButtonOptions } from './tabHeaderClose'

/** Tab headers named after their tabs, each with its close button at x 170-196 */
function tabBar (terminal: TabCloseButtonOptions, names: string[]) {
    const closed: string[] = []
    const renamed: string[] = []
    const active = new Map(names.map(x => [x, false]))
    const button = { getBoundingClientRect: () => ({ left: 170, right: 196, top: 6, bottom: 32 }) } as HTMLElement
    const app = {
        renameTab: (tab: any) => renamed.push(tab),
        closeTab: (tab: any, checkCanClose?: boolean) => {
            expect(checkCanClose).toBe(true)
            closed.push(tab)
        },
    }
    const headers = Object.fromEntries(names.map(name => [name, tabCloseButtonClicks({
        tab: name as unknown as BaseTabComponent,
        get active () { return active.get(name)! },
        terminal,
        closeButton: button,
    }, app)]))
    const select = (name: string) => names.forEach(x => active.set(x, x === name))
    /** One click of a click sequence, on the close button's place or on the title */
    const click = (name: string, detail: number, where: 'button' | 'title' = 'button') => {
        const h = headers[name]
        const event = { detail, clientX: where === 'button' ? 183 : 60, clientY: 19 } as MouseEvent
        h.onMouseDown(event)
        if (where === 'button' && !h.hidden()) {
            h.onCloseButtonClick(event)
        }
        select(name)
        if (detail === 2) {
            h.onDoubleClick()
        }
    }
    return { closed, renamed, headers, active, select, click }
}

const HIDE = { hideCloseButtonOnInactiveTabs: true, doubleClickClosesInactiveTabs: false }
const HIDE_AND_DOUBLE_CLICK = { hideCloseButtonOnInactiveTabs: true, doubleClickClosesInactiveTabs: true }

describe('tab close button clicks', () => {
    it('hides the button on inactive tabs only, and only when turned on', () => {
        const hidden = (terminal: TabCloseButtonOptions, active: boolean) => {
            const bar = tabBar(terminal, ['a'])
            if (active) {
                bar.select('a')
            }
            return bar.headers.a.hidden()
        }
        expect([hidden({}, false), hidden({}, true), hidden(HIDE, false), hidden(HIDE, true)]).toEqual([false, false, true, false])
    })

    it('renames on a double click where the button is hidden', () => {
        const bar = tabBar(HIDE, ['a', 'b'])
        bar.select('b')
        bar.click('a', 1)
        bar.click('a', 2)
        expect(bar.active.get('a')).toBe(true)
        expect([bar.closed, bar.renamed]).toEqual([[], ['a']])

        // A separate click presses the button, now that it can be seen
        bar.click('a', 1)
        expect(bar.closed).toEqual(['a'])
    })

    it('or closes the tab, when turned on', () => {
        const bar = tabBar(HIDE_AND_DOUBLE_CLICK, ['a', 'b'])
        bar.select('b')
        bar.click('a', 1)
        expect(bar.closed).toEqual([])
        bar.click('a', 2)
        expect([bar.closed, bar.renamed]).toEqual([['a'], []])
    })

    it('closes one tab on a double click on a visible button, not the next one that moves into its place', () => {
        // The second click lands on the next tab: on its title while it is still moving, or on its button
        for (const where of ['title', 'button'] as const) {
            for (const [terminal, renamed] of [[HIDE, ['b']], [HIDE_AND_DOUBLE_CLICK, []]] as const) {
                const bar = tabBar(terminal, ['a', 'b'])
                bar.click('b', 1)
                bar.click('a', 1, 'title')
                bar.click('a', 1)
                expect(bar.closed).toEqual(['a'])
                bar.select('b')
                bar.click('b', 2, where)
                expect([bar.closed, bar.renamed]).toEqual([['a'], renamed])
            }
        }
    })

    it('always renames on a double click on the title', () => {
        for (const terminal of [{}, HIDE, HIDE_AND_DOUBLE_CLICK]) {
            const bar = tabBar(terminal, ['a', 'b'])
            bar.select('b')
            for (const name of ['a', 'b', 'b']) {
                bar.click(name, 1, 'title')
                bar.click(name, 2, 'title')
            }
            expect([bar.closed, bar.renamed]).toEqual([[], ['a', 'b', 'b']])
        }
    })

    it('handles double clicks as before while the button is not hidden', () => {
        for (const doubleClickClosesInactiveTabs of [false, true]) {
            const bar = tabBar({ hideCloseButtonOnInactiveTabs: false, doubleClickClosesInactiveTabs }, ['a', 'b'])
            bar.select('b')
            bar.click('a', 1)
            bar.click('a', 2)
            expect([bar.closed, bar.renamed]).toEqual([['a', 'a'], ['a']])
        }
    })
})
