import FuzzySearch from 'fuzzy-search'
import { ConfigService, deepEqual, PartialProfile, PartialProfileGroup, Profile, ProfileGroup, ProfilesService, TranslateService } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import { readProfileGroups } from '../../profileGroups'
import type { SidebarPlusSnippetsService } from '../../snippets.service'
import type { Annotations } from './annotations'
import type { SidebarSettings } from './settings'
import { field } from './state'
import {
    computeWorkspaceFilterState, dropImportedSshConfig, intoCollapsable, isBuiltinFolderProfile, isImportedSshConfigProfile, readCollapsedTable,
} from './treeShape'
import type { TreeGroup } from './types'

/** What a build read of the whole config, before any workspace filtering */
export interface TreeSnapshot {
    /** Every folder with its profiles, cloned, not filtered by workspace */
    raw: PartialProfileGroup<ProfileGroup>[]
    /** Taken out by `hideImportedSsh`: the ~/.ssh/config servers and their folder */
    hiddenImportedSshIds: Set<string>
    /** Those servers, kept for "Pinned": the setting hides the folder, not what was pinned */
    hiddenImportedSshProfiles: PartialProfile<Profile>[]
}

/** The workspace state a build reads and settles */
export interface TreeWorkspaces {
    /** The workspace id as last chosen, before the build checks it still exists */
    selectedId (): string
    /** The build's outcome: the stored workspaces, and the active id once checked */
    loaded (workspaces: SidebarWorkspace[], activeId: string): void
    /** `groups` with "Pinned" in front when something is pinned */
    withFavorites (groups: TreeGroup[], workspace: SidebarWorkspace|null, source: PartialProfileGroup<ProfileGroup>[], pinnable: PartialProfile<Profile>[]): TreeGroup[]
    active (): SidebarWorkspace|null
    narrowedToOpen (): boolean
}

/** A result row: a profile can show twice, in a matching folder and in the flat list */
export interface ResultRow {
    groupId: string
    profile: PartialProfile<Profile>
}

const EMPTY: TreeSnapshot = { raw: [], hiddenImportedSshIds: new Set(), hiddenImportedSshProfiles: [] }

const sameHighlight = (a: { groupId: string, profileId: string|null }|null, b: { groupId: string, profileId: string|null }|null) =>
    a === b || !!a && !!b && a.groupId === b.groupId && a.profileId === b.profileId

/**
 * The profile tree: its build from the config, the rebuilds that keep rows,
 * the search, the keyboard highlight of the results and the folds.
 *
 * Tree nodes are clones (readProfileGroups) and stay plain objects; what
 * renders tracks `rootGroups` and the `nodes` tick, which in-place changes
 * to the nodes (a fold, a drop) bump.
 */
export class TreeModel {
    /** What renders: the build, the search results, or either narrowed to the open profiles */
    readonly rootGroups = field<TreeGroup[]>([])
    readonly snapshot = field<TreeSnapshot>(EMPTY)
    readonly filter = field('')
    readonly highlight = field<{ groupId: string, profileId: string|null }|null>(null, sameHighlight)
    /** The flat build the tree is made of, workspace filtering applied */
    profileGroups: TreeGroup[] = []
    /** The filter field and the scrolling box, set by the view */
    filterInput?: HTMLInputElement
    scroller?: HTMLElement

    private readonly nodes = field(0, () => false)
    /** `rootGroups` before the "Active" narrowing */
    private baseRootGroups: TreeGroup[] = []
    /** Only the latest of overlapping builds and searches lands */
    private loadRequestId = 0
    private filterRequestId = 0
    private builtFrom = ''

    constructor (
        private config: ConfigService,
        private profiles: ProfilesService,
        private translate: TranslateService,
        private snippets: SidebarPlusSnippetsService,
        private settings: SidebarSettings,
        private annotations: Annotations,
        private workspaces: TreeWorkspaces,
        private isOpen: (profileId: string) => boolean,
        private launch: (profile: PartialProfile<Profile>, split: boolean, event?: KeyboardEvent) => Promise<void>,
    ) { }

    async start (): Promise<void> {
        this.builtFrom = this.configKey()
        await this.load()
    }

    /** A config save: rebuilt only when it touched what the tree is built from */
    async configChanged (): Promise<void> {
        const key = this.configKey()
        if (key !== this.builtFrom) {
            this.builtFrom = key
            await this.refreshKeepingView()
        }
    }

    /** Whether the tree shows a rearranged copy (search, "Active"), where a drop would write a wrong order */
    get filtering (): boolean {
        return this.filter().trim().length > 0 || this.workspaces.narrowedToOpen()
    }

    /** Rebuilds what should show, the search included */
    async refresh (): Promise<void> {
        const applied = await this.load()
        if (applied && this.filter.peek().trim()) {
            await this.search()
        }
    }

    /** `refresh()` with the scroll position put back: the search results' rows are recreated (#17) */
    async refreshKeepingView (): Promise<void> {
        const scroller = this.scroller
        const top = scroller?.scrollTop ?? 0
        await this.refresh()
        if (!scroller || !top) {
            return
        }
        setTimeout(() => {
            if (this.scroller === scroller && scroller.scrollTop !== top) {
                scroller.scrollTop = top
            }
        })
    }

    /** Re-applies "Pinned", for a pin toggled without a rebuild */
    favoritesChanged (): void {
        this.setRootGroups(this.withFavorites(this.baseRootGroups.filter(g => g.id !== 'favorites')))
    }

    /** Re-applies the "Active" narrowing */
    narrowingChanged (): void {
        this.setRootGroups(this.baseRootGroups)
    }

    /** A folder's lists, re-read on a rebuild or an in-place change */
    profilesOf (group: TreeGroup): PartialProfile<Profile>[] {
        this.rootGroups()
        this.nodes()
        return [...group.profiles ?? []]
    }

    childrenOf (group: TreeGroup): TreeGroup[] {
        this.rootGroups()
        this.nodes()
        return [...group.children ?? []]
    }

    /** After the nodes changed in place */
    touch (): void {
        this.nodes.set(0)
    }

    ////// FOLDS //////

    isCollapsed (group: TreeGroup): boolean {
        this.nodes()
        return !!group.collapsed
    }

    toggleCollapse (group: TreeGroup): void {
        group.collapsed = !group.collapsed
        const table = readCollapsedTable()
        table[group.id] = group.collapsed
        window.localStorage.sidebarPlusGroupCollapsed = JSON.stringify(table)
        this.touch()
    }

    /** The root is enough: an open folder only shows under open ancestors */
    get anyGroupExpanded (): boolean {
        this.nodes()
        return this.rootGroups().some(group => !group.collapsed)
    }

    /** Every folder at every depth, those the workspace hides too: the fold state is global */
    setAllCollapsed (collapse: boolean): void {
        const table = readCollapsedTable()
        const walk = (groups: TreeGroup[]): void => {
            for (const group of groups) {
                group.collapsed = collapse
                table[group.id] = collapse
                walk(group.children ?? [])
            }
        }
        walk(this.rootGroups.peek())
        for (const group of this.profileGroups) {
            group.collapsed = collapse
            table[group.id] = collapse
        }
        for (const group of this.snapshot.peek().raw) {
            table[group.id] = collapse
        }
        table.favorites = collapse
        window.localStorage.sidebarPlusGroupCollapsed = JSON.stringify(table)
        this.touch()
    }

    ////// BUILD //////

    /** False when a newer build started meanwhile and this one was dropped */
    async load (): Promise<boolean> {
        const requestId = ++this.loadRequestId
        const collapsed = readCollapsedTable()

        // Before the await: a concurrent build must not see a half-applied switch
        const workspaces: SidebarWorkspace[] = this.config.store.sidebarPlus?.workspaces ?? []
        let activeId = this.workspaces.selectedId()
        if (activeId !== 'all' && !workspaces.some(w => w.id === activeId)) {
            // Deleted, possibly by another machine's sync
            activeId = 'all'
        }
        const workspace = activeId === 'all' ? null : workspaces.find(w => w.id === activeId) ?? null

        let groups = await readProfileGroups(this.profiles, this.config)
        // Before the blacklist: once every server in it is hidden, nothing else tells the folder apart
        const importedSshFolderIds = new Set(groups
            .filter(g => !g.editable && g.profiles?.length && g.profiles.every(isImportedSshConfigProfile))
            .map(g => g.id))
        for (const group of groups) {
            if (group.profiles?.length) {
                group.profiles = group.profiles.filter(x => !x.isTemplate && x.id && !this.config.store.profileBlacklist.includes(x.id))
            }
        }

        // A clone of its own: the sorting below mutates each group's `profiles`
        const raw = structuredClone(groups)

        // After the snapshot: recent profiles and snippets still reach these servers
        const hiddenImportedSshIds = this.settings.hideImportedSsh ? dropImportedSshConfig(groups) : new Set<string>()
        if (this.settings.hideImportedSsh) {
            importedSshFolderIds.forEach(id => hiddenImportedSshIds.add(id))
        }
        if (hiddenImportedSshIds.size) {
            groups = groups.filter(g => !hiddenImportedSshIds.has(g.id))
        }
        const hiddenImportedSshProfiles = hiddenImportedSshIds.size
            ? structuredClone(raw.flatMap(g => g.profiles ?? []).filter(p => !!p.id && hiddenImportedSshIds.has(p.id)))
            : []

        const { hiddenGroupIds, hiddenProfileIds } = computeWorkspaceFilterState(groups, workspace)
        if (hiddenGroupIds.size) {
            groups = groups.filter(g => !hiddenGroupIds.has(g.id))
        }

        // A workspace's own order wins per item; an item it never placed keeps the "All" order
        for (const group of groups) {
            if (!group.profiles?.length) {
                continue
            }
            if (hiddenProfileIds.size) {
                group.profiles = group.profiles.filter(x => !hiddenProfileIds.has(x.id!))
            }
            const order = workspace?.profileOrder?.[group.id]
            const index = (p: PartialProfile<Profile>): number => order && p.id ? order.indexOf(p.id) : -1
            group.profiles.sort((a, b) => {
                const ia = index(a)
                const ib = index(b)
                return ia !== -1 && ib !== -1 ? ia - ib : (a.weight ?? 0) - (b.weight ?? 0)
            })
        }

        if (!this.settings.showBuiltinFolder) {
            groups = groups.filter(g => g.id !== 'built-in')
        }
        groups = groups.filter(g => g.id !== 'ungrouped' || (g.profiles?.length ?? 0) > 0)

        const topOrder: Record<string, string[]> = this.config.store.sidebarPlus?.groupOrder ?? {}
        // Per item too: one entry for a parent must not send its other folders to the end
        const groupIndex = (g: PartialProfileGroup<ProfileGroup>): number => {
            const parentKey = g.parentGroupId ?? 'root'
            const workspaceIndex = workspace?.groupOrder?.[parentKey]?.indexOf(g.id) ?? -1
            if (workspaceIndex !== -1) {
                return workspaceIndex
            }
            const topIndex = topOrder[parentKey]?.indexOf(g.id) ?? -1
            return topIndex === -1 ? Number.MAX_SAFE_INTEGER : topIndex
        }
        groups.sort((a, b) => groupIndex(a) - groupIndex(b) || a.name.localeCompare(b.name))
        groups.sort((a, b) => (a.id === 'built-in' || !a.editable ? 1 : 0) - (b.id === 'built-in' || !b.editable ? 1 : 0))
        groups.sort((a, b) => (a.id === 'ungrouped' ? 0 : 1) - (b.id === 'ungrouped' ? 0 : 1))

        if (requestId !== this.loadRequestId) {
            return false
        }

        // Before buildGroupTree(), which rewrites the `children` of the folders reused here
        const reuse = this.rowReuser()
        const profileGroups = reuse(groups.map(g => intoCollapsable(g, collapsed[g.id] ?? false)))
        const rootGroups = this.workspaces.withFavorites(this.profiles.buildGroupTree(profileGroups), workspace, profileGroups, hiddenImportedSshProfiles)
        if (rootGroups[0]?.id === 'favorites') {
            rootGroups[0] = reuse([rootGroups[0]])[0]
        }

        this.workspaces.loaded(workspaces, activeId)
        this.snapshot.set({ raw, hiddenImportedSshIds, hiddenImportedSshProfiles })
        // The snippet service walks a profile up to the root and keeps no tree of its own
        this.snippets.useGroups(raw)
        this.profileGroups = profileGroups
        this.setRootGroups(rootGroups)
        return true
    }

    /** The config a build reads */
    private configKey (): string {
        const store = this.config.store
        return JSON.stringify([
            store.profiles, store.groups, store.sidebarPlus, store.profileBlacklist, store.pluginBlacklist,
            store.terminal?.showBuiltinProfiles, this.workspaces.selectedId(),
        ])
    }

    /**
     * Swaps the folders and profiles of a fresh build for the ones on screen
     * wherever they are unchanged: rows are keyed by identity. A kept folder
     * takes the new profiles list; its children are rebuilt.
     */
    private rowReuser (): (groups: TreeGroup[]) => TreeGroup[] {
        const oldGroups = new Map<string, TreeGroup>()
        const oldProfiles = new Map<string, PartialProfile<Profile>>()
        const index = (groups: TreeGroup[]) => {
            for (const group of groups) {
                oldGroups.set(group.id, group)
                for (const profile of group.profiles ?? []) {
                    if (profile.id) {
                        oldProfiles.set(profile.id, profile)
                    }
                }
                index(group.children ?? [])
            }
        }
        index(this.profileGroups)
        index(this.baseRootGroups)
        const own = ({ profiles: _p, children: _c, ...rest }: TreeGroup) => rest
        return groups => groups.map(group => {
            const profiles = group.profiles?.map(profile => {
                const old = profile.id ? oldProfiles.get(profile.id) : undefined
                return old && deepEqual(old, profile) ? old : profile
            })
            const old = oldGroups.get(group.id)
            const kept = old && deepEqual(own(old), own(group)) ? old : group
            kept.profiles = profiles
            return kept
        })
    }

    private withFavorites (groups: TreeGroup[]): TreeGroup[] {
        return this.workspaces.withFavorites(groups, this.workspaces.active(), this.profileGroups, this.snapshot.peek().hiddenImportedSshProfiles)
    }

    /** Every tree goes through here, so no path skips the "Active" narrowing */
    private setRootGroups (groups: TreeGroup[]): void {
        this.baseRootGroups = groups
        this.rootGroups.set(this.workspaces.narrowedToOpen() ? this.narrowToOpen(groups) : groups)
        this.resetHighlight()
    }

    /** Copies holding the open profiles and the folders above them, forced open */
    private narrowToOpen (groups: TreeGroup[]): TreeGroup[] {
        const kept: TreeGroup[] = []
        for (const group of groups) {
            const children = this.narrowToOpen(group.children ?? [])
            const profiles = (group.profiles ?? []).filter(p => p.id && this.isOpen(p.id))
            if (children.length || profiles.length) {
                kept.push({ ...group, children, profiles, collapsed: false })
            }
        }
        return kept
    }

    ////// SEARCH //////

    async setFilter (text: string): Promise<void> {
        this.filter.set(text)
        await this.search()
    }

    /** Escape: no filter left hiding rows with nothing on screen saying why */
    clearFilter (): void {
        this.filter.set('')
        this.filterInput?.blur()
        void this.search()
    }

    async search (): Promise<void> {
        const requestId = ++this.filterRequestId
        const q = this.filter.peek().trim().toLowerCase()
        if (!q) {
            this.setRootGroups(this.withFavorites(this.profiles.buildGroupTree(this.profileGroups)))
            return
        }

        const profiles = await this.profiles.getProfiles({
            includeBuiltin: this.config.store.terminal.showBuiltinProfiles,
            clone: true,
        })
        if (requestId !== this.filterRequestId) {
            return
        }

        // Everywhere, whatever the workspace hides; but `hideImportedSsh` is a global choice
        const hideImportedSsh = this.settings.hideImportedSsh
        const hideBuiltin = !this.settings.showBuiltinFolder
        const searchable = profiles.filter(p => !p.isTemplate
            && !(hideBuiltin && isBuiltinFolderProfile(p))
            && !(hideImportedSsh && isImportedSshConfigProfile(p)))
        const matches = this.searchProfiles(searchable, q)

        // Notes and tags in passes of their own, as plain substrings: no field grafted onto the profiles
        if (this.settings.showNotes) {
            const found = new Set(matches.map(p => p.id))
            matches.push(...searchable.filter(p => !found.has(p.id) && this.annotations.noteFor(p.id).toLowerCase().includes(q)))
        }
        if (this.settings.showTags) {
            const found = new Set(matches.map(p => p.id))
            matches.push(...searchable.filter(p => !found.has(p.id) && this.annotations.tagsFor(p.id).some(tag => tag.toLowerCase().includes(q))))
        }

        this.setRootGroups([
            ...this.matchingGroups(q),
            {
                id: 'search',
                editable: false,
                name: this.translate.instant('Filter results'),
                icon: 'nf nf-fa-magnifying_glass',
                profiles: matches,
            } as TreeGroup,
        ])
    }

    /** Name matches first (#19). Exact is a substring test; fuzzy takes the letters in order, even far apart */
    private searchProfiles (searchable: PartialProfile<Profile>[], q: string): PartialProfile<Profile>[] {
        let found: PartialProfile<Profile>[]
        let byName: Set<PartialProfile<Profile>>
        if (this.settings.fuzzySearch) {
            found = new FuzzySearch(searchable, ['name', 'description', 'options.host', 'options.user'], { sort: false }).search(q)
            byName = new Set(new FuzzySearch(found, ['name'], { sort: false }).search(q))
        } else {
            const contains = (value: unknown): boolean => typeof value === 'string' && value.toLowerCase().includes(q)
            found = searchable.filter(p => contains(p.name) || contains((p as { description?: unknown }).description)
                || contains(p.options?.host) || contains(p.options?.user))
            byName = new Set(found.filter(p => contains(p.name)))
        }
        return [...found.filter(p => byName.has(p)), ...found.filter(p => !byName.has(p))]
    }

    /** Folders whose name matches, with their contents, forced open; from the unfiltered snapshot */
    private matchingGroups (q: string): TreeGroup[] {
        const { raw, hiddenImportedSshIds } = this.snapshot.peek()
        const candidates = hiddenImportedSshIds.size ? raw.filter(g => !hiddenImportedSshIds.has(g.id)) : raw
        const matches = this.settings.fuzzySearch
            ? new FuzzySearch(candidates, ['name'], { sort: false }).search(q)
            : candidates.filter(g => (g.name ?? '').toLowerCase().includes(q))
        if (!matches.length) {
            return []
        }
        // Built over everything: over the matches alone, a match under a non-matching parent loses its children
        const tree = this.profiles.buildGroupTree(structuredClone(raw).map(g => intoCollapsable(g, false))) as TreeGroup[]
        const matchedIds = new Set(matches.map(g => g.id))
        const found: TreeGroup[] = []
        const walk = (groups: TreeGroup[]): void => {
            for (const group of groups) {
                if (matchedIds.has(group.id)) {
                    // Its subtree renders under it: not listed a second time
                    found.push(group)
                    continue
                }
                walk(group.children ?? [])
            }
        }
        walk(tree)
        return found
    }

    ////// KEYBOARD (#15) //////

    isHighlighted (group: TreeGroup, profile: PartialProfile<Profile>): boolean {
        const lit = this.highlight()
        return !!lit && lit.groupId === group.id && lit.profileId === (profile.id ?? null)
    }

    /** Arrows and Enter while the field holds a search; Ctrl/Meta+Enter are left alone */
    onFilterKeydown (event: KeyboardEvent): void {
        if (event.isComposing || !this.filter.peek().trim()) {
            return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            // Otherwise the caret jumps
            event.preventDefault()
            this.moveHighlight(event.key === 'ArrowDown' ? 1 : -1)
        } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
            event.preventDefault()
            void this.launchHighlighted(event)
        }
    }

    /** The profile rows as rendered, nothing inside a shut folder; walked on a key press only */
    visibleResultRows (): ResultRow[] {
        const rows: ResultRow[] = []
        const walk = (groups: TreeGroup[]): void => {
            for (const group of groups) {
                if (group.collapsed) {
                    continue
                }
                for (const profile of group.profiles ?? []) {
                    rows.push({ groupId: group.id, profile })
                }
                walk(group.children ?? [])
            }
        }
        walk(this.rootGroups.peek())
        return rows
    }

    private highlightedIndex (rows: ResultRow[]): number {
        const lit = this.highlight.peek()
        return lit ? rows.findIndex(row => row.groupId === lit.groupId && (row.profile.id ?? null) === lit.profileId) : -1
    }

    private setHighlight (row: ResultRow|null): void {
        this.highlight.set(row ? { groupId: row.groupId, profileId: row.profile.id ?? null } : null)
    }

    /** First result lit, as in the native selector; nothing without a search */
    private resetHighlight (): void {
        this.setHighlight(this.filter.peek().trim() ? this.visibleResultRows()[0] ?? null : null)
    }

    /** Stops at both ends; a row folded away meanwhile restarts from the top */
    private moveHighlight (step: number): void {
        const rows = this.visibleResultRows()
        if (!rows.length) {
            return
        }
        const current = this.highlightedIndex(rows)
        this.setHighlight(rows[current === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, current + step))])
        // Once the class moved
        setTimeout(() => {
            document.querySelector('.sidebar-plus-tree a.tree-item.keyboard-active')?.scrollIntoView({ block: 'nearest' })
        })
    }

    /** With Shift in a split, with Alt in a new tab even if one is open; the search stays unless `searchClearOnLaunch` */
    private async launchHighlighted (event: KeyboardEvent): Promise<void> {
        const rows = this.visibleResultRows()
        const row = rows[this.highlightedIndex(rows)] ?? rows[0]
        if (!row) {
            return
        }
        await this.launch(row.profile, event.shiftKey, event)
        if (this.settings.clearSearchOnLaunch) {
            this.clearFilter()
        } else {
            setTimeout(() => this.filterInput?.focus())
        }
    }
}
