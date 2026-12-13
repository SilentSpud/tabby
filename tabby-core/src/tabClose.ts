/** Shared by the tabs of one window or split close, so "Disconnect all" covers the rest of it */
export interface TabCloseContext {
    disconnectAll: boolean
}

/**
 * Asks each tab in turn, so a split shows one dialog at a time. Several tabs get a shared
 * context unless the caller passes one; a single tab keeps its plain prompt.
 */
export async function canCloseTabs (
    tabs: readonly { canClose: (context?: TabCloseContext) => Promise<boolean> }[],
    context: TabCloseContext | undefined = tabs.length > 1 ? { disconnectAll: false } : undefined,
): Promise<boolean> {
    for (const tab of tabs) {
        if (!await tab.canClose(context)) {
            return false
        }
    }
    return true
}
