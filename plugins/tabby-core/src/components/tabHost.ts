import { createComponent, createRoot, runWithOwner, type Component } from 'solid-js'
import { insert } from '@solidjs/web'
import type { Injector } from '../di/injector'
import { InjectorProvider } from '../di/solid'

/**
 * Props every tab view receives. The view reads tab state through the tab's
 * reactive getters (`tab.title`, `tab.color`, ...) and observables.
 */
export interface TabViewProps<T = any> {
    tab: T
}

/** A tab's Solid view: `static view: TabView<MyTab> = MyTabView` on the tab class */
export type TabView<T = any> = Component<TabViewProps<T>>

/**
 * The rendered view of one tab: a host element owned by the tab, with the
 * view mounted in its own Solid root. The host element moves between
 * containers (tab bodies, split panes) without re-rendering, which is what
 * Angular's `hostView` + `ViewContainerRef.insert/detach` did.
 */
export interface TabHostView {
    readonly element: HTMLElement
    /** Unmounts the view and removes the host element. */
    dispose (): void
}

export function createTabHostView (tab: object, view: TabView | undefined, tagName: string, injector: Injector): TabHostView {
    const element = document.createElement(tagName)
    element.classList.add('tab-view')
    let dispose: () => void = () => null
    if (view) {
        // Its own root, not owned by whichever component attaches it first.
        // `render()` would flush synchronously, which Solid forbids inside
        // `onSettled` (where TabBody attaches tabs); `insert` schedules the
        // DOM update into the running flush instead, or the next one.
        runWithOwner(null, () => {
            createRoot(rootDispose => {
                dispose = rootDispose
                const content = createComponent(InjectorProvider, {
                    value: injector,
                    get children () {
                        return createComponent(view, { tab })
                    },
                })
                insert(element, () => content)
            })
        })
    }
    return {
        element,
        dispose: () => {
            dispose()
            element.remove()
        },
    }
}
