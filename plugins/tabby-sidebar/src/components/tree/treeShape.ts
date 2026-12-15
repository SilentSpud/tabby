import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import type { CollapsableProfileGroup } from './types'

/* The tree's shape: what its folders hold, what its drop lists are called, and how a selection moves */

/** A profile the "Built-in" folder holds: Tabby's own, with no group of its provider's. */
export function isBuiltinFolderProfile (profile: PartialProfile<Profile>): boolean {
    return !!profile.isBuiltin && !profile.isTemplate && !profile.group
}

/**
 * A profile Tabby generates from ~/.ssh/config. Recognised by what Tabby
 * itself sets (the `openssh-config:` id prefix of its OpenSSH importer and
 * the builtin flag), never by the folder name, which is a display string.
 */
export function isImportedSshConfigProfile (profile: PartialProfile<Profile>): boolean {
    return !!profile.isBuiltin && !!profile.id?.startsWith('openssh-config:')
}

/**
 * Takes the ~/.ssh/config profiles out of `groups` in place, and returns
 * their ids plus those of the read-only folders they leave empty. A user
 * folder is never dropped, even empty: only Tabby's generated folder goes
 * with its profiles. `groups` must be a clone, which is what
 * loadTreeItems() hands it.
 */
export function dropImportedSshConfig (groups: PartialProfileGroup<ProfileGroup>[]): Set<string> {
    const dropped = new Set<string>()
    for (const group of groups) {
        if (!group.profiles?.length) {
            continue
        }
        const kept = group.profiles.filter(p => {
            if (isImportedSshConfigProfile(p)) {
                dropped.add(p.id!)
                return false
            }
            return true
        })
        if (kept.length === group.profiles.length) {
            continue
        }
        group.profiles = kept
        if (!kept.length && !group.editable) {
            dropped.add(group.id)
        }
    }
    return dropped
}

/**
 * Computes, from the *unfiltered* raw group list, the cascaded set of
 * hidden group ids (a hidden parent hides its descendants too, for
 * rendering — buildGroupTree() would otherwise silently drop orphaned
 * children rather than promoting them) and the hidden profile ids. Pure
 * function of its arguments so loadTreeItems() can call it safely
 * regardless of what this.activeWorkspace might have changed to by the
 * time an overlapping call resumes.
 */
export function computeWorkspaceFilterState (
    rawGroups: PartialProfileGroup<ProfileGroup>[],
    workspace: SidebarWorkspace|null,
): { hiddenGroupIds: Set<string>, hiddenProfileIds: Set<string> } {
    if (!workspace) {
        return { hiddenGroupIds: new Set(), hiddenProfileIds: new Set() }
    }

    const byId = new Map(rawGroups.map(g => [g.id, g]))
    const directHidden = new Set(workspace.hiddenGroupIds)
    const cache = new Map<string, boolean>()
    const isHiddenById = (id: string): boolean => {
        if (cache.has(id)) {
            return cache.get(id)!
        }
        let result: boolean
        if (directHidden.has(id)) {
            result = true
        } else {
            const parentId = byId.get(id)?.parentGroupId
            result = parentId ? isHiddenById(parentId) : false
        }
        cache.set(id, result)
        return result
    }

    return {
        hiddenGroupIds: new Set(rawGroups.filter(g => isHiddenById(g.id)).map(g => g.id)),
        hiddenProfileIds: new Set(workspace.hiddenProfileIds),
    }
}

/** `localStorage.sidebarPlusGroupCollapsed`: group id → folded. Per machine and global, not per workspace. */
export function readCollapsedTable (): Record<string, boolean> {
    return JSON.parse(window.localStorage.sidebarPlusGroupCollapsed ?? '{}')
}

export function intoCollapsable (group: PartialProfileGroup<ProfileGroup>, collapsed: boolean): PartialProfileGroup<CollapsableProfileGroup> {
    return { ...group, collapsed } as PartialProfileGroup<CollapsableProfileGroup>
}

export function groupIdFromContainerId (containerId: string): string {
    return containerId.replace(/^profiles-/, '')
}

/**
 * Group ids that name a view, not a folder.
 *
 * Their rows live in real folders elsewhere — "Pinned" gathers pinned
 * profiles from anywhere, the search group flattens the whole tree — so
 * their displayed order describes nothing that can be written back.
 * `ungrouped` is deliberately absent: it really is where profiles with no
 * group live, and its order is theirs.
 */
const SYNTHETIC_GROUP_IDS = ['favorites', 'search']

export function isSyntheticGroupId (groupId: string): boolean {
    return SYNTHETIC_GROUP_IDS.includes(groupId)
}

/** `groups-<id>` → that group's id, `groups-root` → null (the shape persistGroupOrder() expects for the root level). */
export function parentGroupIdFromGroupContainerId (containerId: string): string|null {
    const id = containerId.replace(/^groups-/, '')
    return id === 'root' ? null : id
}

/**
 * Reorders a whole multi-selection within one folder: every selected row
 * is pulled out and re-inserted as a single contiguous block at the drop
 * point.
 *
 * Placement is driven by `hoveredProfileId` — the row genuinely under the
 * pointer — and the block goes *below* it, which the user found the natural
 * reading of dropping onto a row.
 *
 * `targetIndex` (CDK's `currentIndex`) is only a fallback for when the
 * pointer is over no row at all, or over one of the dragged rows
 * themselves. Deriving the position from it was the first approach and it
 * was wrong in both directions: the block landed above the targeted row
 * whichever way the drag came from, because `currentIndex` is expressed
 * against the array minus the single row CDK tracked, not minus the whole
 * selection.
 */
export function moveSelectionWithinArray (
    data: PartialProfile<Profile>[],
    selectedIds: Set<string>,
    targetIndex: number,
    hoveredProfileId: string|null,
): void {
    const isSelected = (p: PartialProfile<Profile>): boolean => !!p.id && selectedIds.has(p.id)
    const block = data.filter(isSelected)
    const rest = data.filter(p => !isSelected(p))

    let insertAt = -1
    if (hoveredProfileId) {
        const hoveredIndex = data.findIndex(p => p.id === hoveredProfileId)
        if (hoveredIndex !== -1) {
            // The hovered row may itself be part of the block — easy to hit
            // when dragging upwards, since the selected rows travel under
            // the cursor. Anchor on the nearest *unselected* row at or
            // above it instead of giving up: that row is what the block
            // should land beneath. None above at all means the block
            // belongs at the very top.
            let anchorIndex = -1
            for (let i = hoveredIndex; i >= 0; i--) {
                if (!isSelected(data[i])) {
                    anchorIndex = i
                    break
                }
            }
            if (anchorIndex === -1) {
                insertAt = 0
            } else {
                insertAt = rest.findIndex(p => p.id === data[anchorIndex].id) + 1
            }
        }
    }
    if (insertAt === -1) {
        insertAt = 0
        for (let i = 0; i < Math.min(targetIndex, data.length); i++) {
            if (!isSelected(data[i])) {
                insertAt++
            }
        }
    }
    rest.splice(insertAt, 0, ...block)
    // Spliced in place rather than reassigned: `data` is the very array the
    // template renders and CDK holds a reference to.
    data.splice(0, data.length, ...rest)
}

export function sortGroupIdsByDepthDesc (groups: PartialProfileGroup<ProfileGroup>[]): string[] {
    const byId = new Map(groups.map(g => [g.id, g]))
    const depthCache = new Map<string, number>()
    const depthOf = (id: string): number => {
        if (depthCache.has(id)) {
            return depthCache.get(id)!
        }
        const parentId = (byId.get(id) as any)?.parentGroupId
        const depth = parentId && byId.has(parentId) ? depthOf(parentId) + 1 : 0
        depthCache.set(id, depth)
        return depth
    }
    return [...groups].sort((a, b) => depthOf(b.id) - depthOf(a.id)).map(g => `groups-${g.id}`)
}
