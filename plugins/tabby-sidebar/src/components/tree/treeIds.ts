import type { ConfigService, PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import type { SidebarPlusSnippetsService } from '../../snippets.service'
import type { Annotations } from './annotations'

type Order = Record<string, string[]>

/** Renames `oldId` wherever it is a value of a sibling list, and as the key of its own children's list */
export function renameOrderKey (order: Order|undefined, oldId: string, newId: string): void {
    if (!order) {
        return
    }
    for (const key of Object.keys(order)) {
        const index = order[key].indexOf(oldId)
        if (index !== -1) {
            order[key][index] = newId
        }
    }
    if (order[oldId]) {
        order[newId] = order[oldId]
        delete order[oldId]
    }
}

/**
 * Whether `candidateId` is `ancestorId` or nested under it. Walks the
 * unfiltered groups: a chain through a folder the workspace hides would
 * otherwise stop early and miss a cycle.
 */
export function isSelfOrDescendant (groups: PartialProfileGroup<ProfileGroup>[], candidateId: string, ancestorId: string): boolean {
    let current = groups.find(g => g.id === candidateId)
    while (current) {
        if (current.id === ancestorId) {
            return true
        }
        const parentId = current.parentGroupId
        current = parentId ? groups.find(g => g.id === parentId) : undefined
    }
    return false
}

/** Runs `edit` on the folder collapse table in localStorage; unreadable storage is not worth failing an edit over */
function editCollapsedTable (edit: (table: Record<string, boolean>) => boolean): void {
    try {
        const table = JSON.parse(window.localStorage.sidebarPlusGroupCollapsed ?? '{}')
        if (edit(table)) {
            window.localStorage.sidebarPlusGroupCollapsed = JSON.stringify(table)
        }
    } catch { }
}

/**
 * Everything the sidebar keys by a profile or folder id, followed through a
 * folder's change of id and forgotten on a deletion.
 *
 * A state left on an old id does not fail, it silently reverts to its
 * default. Every write reassigns its top-level key: a nested in-place
 * mutation never persists. Nothing here saves, the caller does.
 */
export class TreeIds {
    constructor (
        private config: ConfigService,
        private snippets: SidebarPlusSnippetsService,
        private annotations: Annotations,
        /** The tree's unfiltered groups, provider profiles included */
        private rawGroups: () => PartialProfileGroup<ProfileGroup>[],
    ) { }

    /**
     * Drops ids that match nothing from every order map, keys and values. Run
     * on each order write rather than on load, so reading the tree never
     * rewrites the config.
     */
    pruneOrders (): void {
        const groups = this.config.store.groups
        // An empty store (mid-load, or a config that failed to parse) is no evidence that nothing exists
        if (!groups?.length) {
            return
        }
        const liveGroupIds = new Set<string>(groups.map((g: PartialProfileGroup<ProfileGroup>) => g.id))
        const liveProfileIds = new Set<string>((this.config.store.profiles ?? []).map((p: PartialProfile<Profile>) => p.id).filter(Boolean))
        // The store holds the user's entries only, not the providers' profiles and their synthetic folders
        for (const group of this.rawGroups()) {
            liveGroupIds.add(group.id)
            for (const profile of group.profiles ?? []) {
                if (profile.id) {
                    liveProfileIds.add(profile.id)
                }
            }
        }
        // The top level and Tabby's catch-all are legitimate keys without a folder
        const keptKey = (key: string): boolean => key === 'root' || key === 'ungrouped' || liveGroupIds.has(key)
        const prune = (order: Order|undefined, liveValues: Set<string>): Order => {
            const pruned: Order = {}
            for (const [key, ids] of Object.entries(order ?? {})) {
                if (keptKey(key)) {
                    pruned[key] = ids.filter(id => liveValues.has(id))
                }
            }
            return pruned
        }

        const sidebarPlus = this.config.store.sidebarPlus
        if (!sidebarPlus) {
            return
        }
        sidebarPlus.groupOrder = prune(sidebarPlus.groupOrder, liveGroupIds)
        const workspaces: SidebarWorkspace[] = sidebarPlus.workspaces ?? []
        for (const ws of workspaces) {
            ws.groupOrder = prune(ws.groupOrder, liveGroupIds)
            ws.profileOrder = prune(ws.profileOrder, liveProfileIds)
        }
        sidebarPlus.workspaces = workspaces
    }

    /**
     * Drops every trace of a deleted id, in every workspace: the one not on
     * screen is the one nobody cleans by hand. Called once the entry is gone
     * from the store, so the order sweep sees it as dead.
     */
    forget (kind: 'profile'|'group', id: string): void {
        this.config.store.sidebarPlus ??= {}
        const sidebarPlus = this.config.store.sidebarPlus
        const without = (list: string[]|undefined): string[] => (list ?? []).filter(x => x !== id)
        if (kind === 'profile') {
            sidebarPlus.favorites = without(sidebarPlus.favorites)
        } else {
            sidebarPlus.favoriteGroups = without(sidebarPlus.favoriteGroups)
        }
        const workspaces: SidebarWorkspace[] = sidebarPlus.workspaces ?? []
        for (const ws of workspaces) {
            if (kind === 'profile') {
                ws.favorites = without(ws.favorites)
                ws.hiddenProfileIds = without(ws.hiddenProfileIds)
            } else {
                ws.favoriteGroups = without(ws.favoriteGroups)
                ws.hiddenGroupIds = without(ws.hiddenGroupIds)
            }
        }
        sidebarPlus.workspaces = workspaces

        // The snippet library itself stays, see the service
        this.snippets.forget(id)
        this.annotations.moveNote(id, null)
        if (kind === 'profile') {
            this.annotations.setTags(id, [])
        } else {
            editCollapsedTable(table => id in table && delete table[id])
        }
        this.pruneOrders()
    }

    /** Carries everything keyed by a folder's id to the one a re-parenting gave it */
    migrateGroup (oldId: string, newId: string): void {
        this.config.store.sidebarPlus ??= {}
        const sidebarPlus = this.config.store.sidebarPlus
        const workspaces: SidebarWorkspace[] = sidebarPlus.workspaces ?? []
        for (const ws of workspaces) {
            const hiddenIndex = ws.hiddenGroupIds.indexOf(oldId)
            if (hiddenIndex !== -1) {
                ws.hiddenGroupIds[hiddenIndex] = newId
            }
            const favoriteIndex = ws.favoriteGroups?.indexOf(oldId) ?? -1
            if (favoriteIndex !== -1) {
                ws.favoriteGroups[favoriteIndex] = newId
            }
            renameOrderKey(ws.groupOrder, oldId, newId)
            // Profile order is keyed by the owning folder too
            if (ws.profileOrder?.[oldId]) {
                ws.profileOrder[newId] = ws.profileOrder[oldId]
                delete ws.profileOrder[oldId]
            }
        }
        sidebarPlus.workspaces = workspaces

        // The "All" workspace's favorites live at the top level
        const favorites: string[] = sidebarPlus.favoriteGroups ?? []
        const topLevelIndex = favorites.indexOf(oldId)
        if (topLevelIndex !== -1) {
            favorites[topLevelIndex] = newId
            sidebarPlus.favoriteGroups = favorites
        }
        sidebarPlus.groupOrder ??= {}
        renameOrderKey(sidebarPlus.groupOrder, oldId, newId)

        // Forgotten, a moved folder would lose its snippets and its profiles the ones they inherit
        this.snippets.migrate(oldId, newId)
        this.annotations.moveNote(oldId, newId)
        editCollapsedTable(table => {
            if (!(oldId in table)) {
                return false
            }
            table[newId] = table[oldId]
            delete table[oldId]
            return true
        })
    }
}
