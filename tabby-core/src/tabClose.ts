/** Shared by the tabs of one window or split close, so "Disconnect all" covers the rest of it */
export interface TabCloseContext {
    disconnectAll: boolean
}

/**
 * What `canClose()` answers: false keeps the tab open, `'confirmed'` says the tab has asked the
 * user itself, so "Ask before closing a tab" doesn't ask again
 */
export type TabCloseResult = boolean | 'confirmed'

/**
 * Asks each tab in turn, so a split shows one dialog at a time. Several tabs get a shared
 * context unless the caller passes one; a single tab keeps its plain prompt.
 */
export async function canCloseTabs (
    tabs: readonly { canClose: (context?: TabCloseContext) => Promise<TabCloseResult> }[],
    context: TabCloseContext | undefined = tabs.length > 1 ? { disconnectAll: false } : undefined,
): Promise<TabCloseResult> {
    let confirmed = false
    for (const tab of tabs) {
        const answer = await tab.canClose(context)
        if (!answer) {
            return false
        }
        confirmed ||= answer === 'confirmed'
    }
    return confirmed ? 'confirmed' : true
}
