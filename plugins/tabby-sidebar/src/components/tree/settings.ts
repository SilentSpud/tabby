import { ConfigService, HostAppService, HostWindowService, Platform, SplitDirection } from 'tabby-core'
import { hostSupports } from '../../hostCompat'

/**
 * The sidebar's settings as the tree reads them. Plain getters: `config.store`
 * tracks its keys for Solid, so views that read these follow config saves.
 */
export class SidebarSettings {
    constructor (
        private config: ConfigService,
        private hostApp: HostAppService,
        private hostWindow: HostWindowService,
    ) { }

    private get store (): Record<string, any>|undefined {
        return this.config.store.sidebarPlus
    }

    // A block can be off because the user unticked it or because the host
    // lacks what it needs; callers only ever want both answers combined.
    get showActiveSessions (): boolean {
        return (this.store?.showActiveSessions ?? true) && hostSupports('ssh-tab')
    }

    /** No host gate: a relaunch works for any provider's profile */
    get showRecentProfiles (): boolean {
        return this.store?.showRecentProfiles ?? true
    }

    get showTunnels (): boolean {
        return (this.store?.showTunnels ?? true) && hostSupports('ssh-tab')
    }

    get showTransfers (): boolean {
        return this.store?.showTransfers ?? true
    }

    get showWorkspaces (): boolean {
        return this.store?.showWorkspaces ?? true
    }

    get showFilter (): boolean {
        return this.store?.showFilter ?? true
    }

    get showSnippets (): boolean {
        return this.store?.showSnippets ?? true
    }

    get showNotes (): boolean {
        return this.store?.showNotes ?? true
    }

    get showTags (): boolean {
        return this.store?.showTags ?? false
    }

    get showActiveToggle (): boolean {
        return this.store?.showActiveToggle ?? true
    }

    get workspaceSelectorMode (): 'tabs'|'dropdown' {
        return this.store?.workspaceSelectorMode ?? 'tabs'
    }

    get searchSplitSide (): SplitDirection {
        const side = this.store?.searchSplitSide
        return side === 'l' || side === 't' || side === 'b' ? side : 'r'
    }

    get clearSearchOnLaunch (): boolean {
        return this.store?.searchClearOnLaunch ?? false
    }

    /** Letters in order, even far apart; off by default since #19 */
    get fuzzySearch (): boolean {
        return this.store?.searchFuzzy ?? false
    }

    /** Tabby's own switch, then the sidebar's: either one takes the Built-in folder away */
    get showBuiltinFolder (): boolean {
        return !!this.config.store.terminal.showBuiltinProfiles && !(this.store?.hideBuiltinFolder ?? false)
    }

    get focusOpenTab (): boolean {
        return this.store?.focusOpenTab ?? true
    }

    get hideImportedSsh (): boolean {
        return this.store?.hideImportedSsh ?? false
    }

    get compactRows (): boolean {
        return this.store?.compactRows ?? false
    }

    /** One tree level, the width of a folder's chevron column (#14); matches the stylesheet's compact step */
    get indentStep (): number {
        return this.compactRows ? 14 : 20
    }

    /** Long names wrap instead of ending in an ellipsis (#10) */
    get wrapNames (): boolean {
        return this.store?.wrapNames ?? false
    }

    /** No line limit on wrapped names (#18) */
    get wrapNamesUnlimited (): boolean {
        return this.wrapNames && (this.store?.wrapNamesUnlimited ?? false)
    }

    /**
     * Room for the macOS traffic lights (#13), which the "thin" frame draws
     * over the sidebar's corner. Tabby's own condition for its `mac-inset`.
     */
    get macInset (): boolean {
        return this.hostApp.platform === Platform.macOS
            && !this.hostWindow.isFullscreen
            && this.config.store.appearance?.frame === 'thin'
    }
}
