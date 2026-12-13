import type { BaseTabComponent } from './baseTab.component'

export interface TabCloseButtonOptions {
    hideCloseButtonOnInactiveTabs?: boolean
    doubleClickClosesInactiveTabs?: boolean
}

export interface TabCloseButtonState {
    tab: BaseTabComponent
    active: boolean
    terminal: TabCloseButtonOptions
    closeButton?: HTMLElement
}

interface TabActions {
    closeTab: (tab: BaseTabComponent, checkCanClose?: boolean) => unknown
    renameTab: (tab: BaseTabComponent) => unknown
}

/** The close button the current click sequence started on; it may be on another header by the second click */
let pressedCloseButton: { tab: BaseTabComponent, hidden: boolean } | null = null

/**
 * Clicks on a tab header's close button, which `hideCloseButtonOnInactiveTabs` hides (keeping
 * its space, so nothing moves under the cursor) until the tab is selected. `state` is read live.
 */
export function tabCloseButtonClicks (state: TabCloseButtonState, app: TabActions) {
    const hidden = () => !state.active && !!state.terminal.hideCloseButtonOnInactiveTabs

    // A hidden button gets no events of its own
    const isOnCloseButton = (event: MouseEvent) => {
        const box = state.closeButton?.getBoundingClientRect()
        return !!box && event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom
    }

    return {
        hidden,

        onMouseDown (event: MouseEvent): void {
            if (event.detail === 1) {
                pressedCloseButton = isOnCloseButton(event) ? { tab: state.tab, hidden: hidden() } : null
            }
        },

        onCloseButtonClick (event: MouseEvent): void {
            // The first click of a double click may have selected the tab and revealed the button
            if (event.detail > 1 && state.terminal.hideCloseButtonOnInactiveTabs) {
                return
            }
            app.closeTab(state.tab, true)
        },

        onDoubleClick (): void {
            const { tab, terminal } = state
            if (pressedCloseButton && terminal.hideCloseButtonOnInactiveTabs && terminal.doubleClickClosesInactiveTabs) {
                // A visible button has closed its tab on the first click, and this may be the next tab
                if (pressedCloseButton.hidden && pressedCloseButton.tab === tab) {
                    app.closeTab(tab, true)
                }
                return
            }
            app.renameTab(tab)
        },
    }
}
