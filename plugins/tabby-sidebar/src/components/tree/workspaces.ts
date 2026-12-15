import { ConfigService, PartialProfile, PartialProfileGroup, PlatformService, Profile, ProfileGroup, TAB_COLORS, TranslateService } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import type { SidebarPlusNoticesService } from '../../notices.service'
import { buildWorkspacePayload, generateWorkspaceId, parseWorkspacePayload, uniqueWorkspaceName } from '../../workspaceShare'
import type { SidebarSettings } from './settings'
import { field } from './state'
import type { TreeSnapshot, TreeWorkspaces } from './treeModel'
import { intoCollapsable, readCollapsedTable } from './treeShape'
import type { TreeGroup } from './types'

/** Keys a workspace row by what it shows, so an edit made in place re-renders it */
export function workspaceKey (workspace: SidebarWorkspace): string {
    return JSON.stringify([workspace.id, workspace.name, workspace.icon ?? '', workspace.color ?? ''])
}

/**
 * The workspaces, the active one, the "Active" tab, pins and hidden items.
 *
 * `list` holds the stored objects themselves, as the last build read them:
 * every write edits them and reassigns `sidebarPlus.workspaces`, since a
 * nested in-place mutation never persists. Which workspace is active is per
 * machine, in localStorage.
 */
export class WorkspacesModel implements TreeWorkspaces {
    readonly list = field<SidebarWorkspace[]>([], () => false)
    readonly activeId = field<string>(window.localStorage.sidebarPlusActiveWorkspace ?? 'all')
    /** The "Active" tab (#8): narrows whatever shows to the profiles with an open tab. Per machine */
    readonly activeOnly = field(window.localStorage.sidebarPlusActiveOnly === '1')
    /** The hidden-items panel shows instead of the tree */
    readonly hiddenPanel = field(false)

    constructor (
        private config: ConfigService,
        private platform: PlatformService,
        private notices: SidebarPlusNoticesService,
        private translate: TranslateService,
        private settings: SidebarSettings,
        private snapshot: () => TreeSnapshot,
    ) { }

    /** A copy of the list, for a `<For>` */
    rows (): SidebarWorkspace[] {
        return [...this.list()]
    }

    selectedId (): string {
        return this.activeId.peek()
    }

    /** "All" is null */
    active (): SidebarWorkspace|null {
        // The list read either way: its entries change in place, pins on "All" included
        const list = this.list()
        const id = this.activeId()
        return id === 'all' ? null : list.find(w => w.id === id) ?? null
    }

    loaded (workspaces: SidebarWorkspace[], activeId: string): void {
        this.list.set(workspaces)
        this.activeId.set(activeId)
        // Not while the block is off: it shows "All" without that being the user's choice
        if (this.settings.showWorkspaces) {
            window.localStorage.sidebarPlusActiveWorkspace = activeId
        }
    }

    /** The caller rebuilds the tree */
    select (id: string): void {
        this.activeId.set(id)
        window.localStorage.sidebarPlusActiveWorkspace = id
        this.hiddenPanel.set(false)
    }

    /**
     * After a config save: the block switched off shows "All" without
     * overwriting the stored choice, which comes back with the block.
     */
    reconcile (): void {
        if (this.settings.showWorkspaces) {
            this.activeId.set(window.localStorage.sidebarPlusActiveWorkspace ?? 'all')
        } else {
            this.activeId.set('all')
            this.hiddenPanel.set(false)
        }
    }

    ////// "ACTIVE" TAB //////

    /** The block switch suspends the tab without forgetting it was on */
    narrowedToOpen (): boolean {
        return this.activeOnly() && this.settings.showActiveToggle
    }

    /** The caller re-narrows the tree. The hidden-items panel goes, as on a workspace switch */
    toggleActiveOnly (): void {
        const on = !this.activeOnly.peek()
        this.activeOnly.set(on)
        window.localStorage.sidebarPlusActiveOnly = on ? '1' : '0'
        this.hiddenPanel.set(false)
    }

    ////// FAVOURITES //////
    // "All" keeps the top-level `favorites`/`favoriteGroups`; each workspace has its own lists.
    // Profile and folder ids have no shared namespace, hence two lists.

    isFavorite (profile: PartialProfile<Profile>): boolean {
        return !!profile.id && this.favoriteIds().includes(profile.id)
    }

    isFavoriteGroup (group: PartialProfileGroup<ProfileGroup>): boolean {
        return this.favoriteGroupIds().includes(group.id)
    }

    /** Saves; the caller re-applies "Pinned" */
    toggleFavorite (profile: PartialProfile<Profile>): void {
        if (profile.id) {
            this.toggleIn('favorites', profile.id)
        }
    }

    toggleFavoriteGroup (group: PartialProfileGroup<ProfileGroup>): void {
        this.toggleIn('favoriteGroups', group.id)
    }

    /** "Pinned" in front of `groups`; its fold is read back like any folder's */
    withFavorites (
        groups: TreeGroup[],
        workspace: SidebarWorkspace|null,
        source: PartialProfileGroup<ProfileGroup>[],
        pinnable: PartialProfile<Profile>[],
    ): TreeGroup[] {
        const ids = workspace ? workspace.favorites ?? [] : this.config.store.sidebarPlus?.favorites ?? []
        if (!ids.length) {
            return groups
        }
        // Pinned servers `hideImportedSsh` took out of the tree stay pinned
        const all = [...source.flatMap(g => g.profiles ?? []), ...pinnable]
        const profiles = ids.map(id => all.find(p => p.id === id)).filter((p): p is PartialProfile<Profile> => !!p)
        if (!profiles.length) {
            return groups
        }
        const pinned = intoCollapsable({
            id: 'favorites',
            name: this.translate.instant('Pinned'),
            icon: 'nf nf-fa-star',
            editable: false,
            profiles,
        } as PartialProfileGroup<ProfileGroup>, readCollapsedTable().favorites ?? false)
        return [pinned, ...groups]
    }

    private favoriteIds (): string[] {
        const workspace = this.active()
        return workspace ? workspace.favorites ?? [] : this.config.store.sidebarPlus?.favorites ?? []
    }

    private favoriteGroupIds (): string[] {
        const workspace = this.active()
        return workspace ? workspace.favoriteGroups ?? [] : this.config.store.sidebarPlus?.favoriteGroups ?? []
    }

    private toggleIn (key: 'favorites'|'favoriteGroups', id: string): void {
        const workspace = this.active()
        const store = this.store()
        const ids: string[] = workspace ? workspace[key] ??= [] : store[key] ??= []
        const index = ids.indexOf(id)
        if (index === -1) {
            ids.push(id)
        } else {
            ids.splice(index, 1)
        }
        if (workspace) {
            store.workspaces = this.list.peek()
        } else {
            store[key] = ids
        }
        this.list.set(this.list.peek())
        void this.config.save()
    }

    ////// HIDDEN ITEMS //////
    // Hidden from the context menu, shown again from the panel. Never on "All".

    /** Directly hidden ones, not their descendants; not what `hideImportedSsh` took out, which would stay hidden anyway */
    hiddenGroups (): PartialProfileGroup<ProfileGroup>[] {
        const workspace = this.active()
        if (!workspace?.hiddenGroupIds.length) {
            return []
        }
        const { raw, hiddenImportedSshIds } = this.snapshot()
        return raw.filter(g => workspace.hiddenGroupIds.includes(g.id) && !hiddenImportedSshIds.has(g.id))
    }

    hiddenProfiles (): PartialProfile<Profile>[] {
        const workspace = this.active()
        if (!workspace?.hiddenProfileIds.length) {
            return []
        }
        const { raw, hiddenImportedSshIds } = this.snapshot()
        return raw.flatMap(g => g.profiles ?? []).filter(p => p.id && workspace.hiddenProfileIds.includes(p.id) && !hiddenImportedSshIds.has(p.id))
    }

    /** False when there is nothing to hide it from */
    async hide (target: { profile?: PartialProfile<Profile>|null, group?: PartialProfileGroup<ProfileGroup>|null }): Promise<boolean> {
        const workspace = this.active()
        if (!workspace) {
            return false
        }
        if (target.profile?.id) {
            if (!workspace.hiddenProfileIds.includes(target.profile.id)) {
                workspace.hiddenProfileIds.push(target.profile.id)
            }
        } else if (target.group) {
            if (!workspace.hiddenGroupIds.includes(target.group.id)) {
                workspace.hiddenGroupIds.push(target.group.id)
            }
        } else {
            return false
        }
        await this.saveList()
        return true
    }

    async restoreGroup (group: PartialProfileGroup<ProfileGroup>): Promise<void> {
        const workspace = this.active()
        if (!workspace) {
            return
        }
        const index = workspace.hiddenGroupIds.indexOf(group.id)
        if (index !== -1) {
            workspace.hiddenGroupIds.splice(index, 1)
        }
        await this.saveList()
    }

    async restoreProfile (profile: PartialProfile<Profile>): Promise<void> {
        const workspace = this.active()
        if (!workspace || !profile.id) {
            return
        }
        const index = workspace.hiddenProfileIds.indexOf(profile.id)
        if (index !== -1) {
            workspace.hiddenProfileIds.splice(index, 1)
        }
        await this.saveList()
    }

    ////// CRUD //////

    /** The new id, null for a blank name. The caller selects it */
    async create (name: string): Promise<string|null> {
        name = name.trim()
        if (!name) {
            return null
        }
        const id = `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        await this.edit(workspaces => {
            workspaces.push({
                id,
                name,
                hiddenProfileIds: [],
                hiddenGroupIds: [],
                favorites: [],
                favoriteGroups: [],
                groupOrder: {},
                profileOrder: {},
            })
        })
        return id
    }

    /**
     * From an exported workspace on the clipboard, trusted for nothing: the
     * id is always minted fresh, and a taken name gets a suffix (a workspace
     * has no contents to merge). Not selected, like one made by hand.
     * False when the clipboard holds none; the caller rebuilds the tree.
     */
    async importFromClipboard (): Promise<boolean> {
        const { payload, error } = parseWorkspacePayload(await this.platform.readClipboard())
        if (!payload) {
            this.notices.error(error ? this.translate.instant(error.message, error.params) : this.translate.instant('The clipboard does not hold an exported workspace.'))
            return false
        }
        let name = ''
        await this.edit(workspaces => {
            name = uniqueWorkspaceName(payload.workspace.name?.trim() || this.translate.instant('Imported workspace'), workspaces.map(w => w.name))
            const created: SidebarWorkspace = {
                id: generateWorkspaceId(),
                name,
                hiddenProfileIds: payload.workspace.hiddenProfileIds,
                hiddenGroupIds: payload.workspace.hiddenGroupIds,
                favorites: payload.workspace.favorites,
                favoriteGroups: payload.workspace.favoriteGroups,
                groupOrder: payload.workspace.groupOrder,
                profileOrder: payload.workspace.profileOrder,
            }
            if (payload.workspace.icon !== undefined) {
                created.icon = payload.workspace.icon
            }
            if (payload.workspace.color !== undefined) {
                created.color = payload.workspace.color
            }
            workspaces.push(created)
        })
        this.notices.notice(this.translate.instant('Workspace "{name}" imported.', { name }))
        return true
    }

    /** False for a blank name */
    async rename (id: string, name: string): Promise<boolean> {
        name = name.trim()
        if (!name) {
            return false
        }
        await this.edit(workspaces => {
            const target = workspaces.find(w => w.id === id)
            if (target) {
                target.name = name
            }
        })
        return true
    }

    /** The caller switches to "All" when it was the active one */
    async remove (id: string): Promise<void> {
        this.store().workspaces = (this.store().workspaces ?? []).filter((w: SidebarWorkspace) => w.id !== id)
        await this.config.save()
    }

    /** Everything but the id, minted again on import; a workspace holds ids only, nothing secret */
    copy (workspace: SidebarWorkspace): void {
        this.platform.setClipboard({ text: JSON.stringify(buildWorkspacePayload(workspace), null, 2) })
        this.notices.notice(this.translate.instant('Workspace "{name}" copied.', { name: workspace.name }))
    }

    /** Tabby's tab palette; its "No color" is offered apart */
    colors (): { name: string, value: string }[] {
        return TAB_COLORS
            .filter(c => c.value !== null)
            .map(c => ({ name: this.translate.instant(c.name), value: c.value as string }))
    }

    /** Null removes the key rather than storing an empty string, so `if (workspace.color)` stays the test */
    async setColor (id: string, color: string|null): Promise<void> {
        await this.edit(workspaces => {
            const target = workspaces.find(w => w.id === id)
            if (target && color) {
                target.color = color
            } else if (target) {
                delete target.color
            }
        })
    }

    private store (): Record<string, any> {
        this.config.store.sidebarPlus ??= {}
        return this.config.store.sidebarPlus
    }

    /** Edits the stored list and reassigns it */
    private async edit (fn: (workspaces: SidebarWorkspace[]) => void): Promise<void> {
        const workspaces: SidebarWorkspace[] = this.store().workspaces ?? []
        fn(workspaces)
        this.store().workspaces = workspaces
        await this.config.save()
    }

    private async saveList (): Promise<void> {
        this.store().workspaces = this.list.peek()
        this.list.set(this.list.peek())
        await this.config.save()
    }
}
