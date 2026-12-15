import {
    ConfigService, DropEvent, moveItemInArray, NotificationsService, PartialProfile, PartialProfileGroup, Profile, ProfileGroup, ProfilesService,
    transferArrayItem, TranslateService,
} from 'tabby-core'
import { readProfileGroups } from '../../profileGroups'
import type { DragHoverModel } from './dragState'
import type { SelectionModel } from './selection'
import { isSelfOrDescendant, TreeIds } from './treeIds'
import type { TreeModel } from './treeModel'
import { groupIdFromContainerId, isSyntheticGroupId, moveSelectionWithinArray, parentGroupIdFromGroupContainerId } from './treeShape'
import type { TreeGroup } from './types'
import type { WorkspacesModel } from './workspaces'

/** A drop list's id names what it holds: `profiles-<id>`, `groups-<id>`, `groups-root` */
function listsOf<L> (event: DropEvent<unknown, L>): { from: { id: string, data: L }, to: { id: string, data: L }, sameList: boolean } {
    const from = event.previousList ?? event.list
    return {
        from: { id: from.element.id, data: from.data },
        to: { id: event.list.element.id, data: event.list.data },
        sameList: from.element === event.list.element,
    }
}

/**
 * What a drop writes: profiles moved and reordered, folders reordered and
 * re-parented, and the sibling orders kept per workspace.
 *
 * Outside "All" a reorder never touches a profile's `weight` and writes the
 * workspace's own `profileOrder`/`groupOrder` instead; an order list only
 * describes what shows there. The handlers rearrange the rendered lists in
 * place first, as the drop shows them, then persist.
 */
export class TreeDrop {
    constructor (
        private config: ConfigService,
        private profiles: ProfilesService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private ids: TreeIds,
        private selection: SelectionModel,
        private drag: DragHoverModel,
        private tree: TreeModel,
        private workspaces: WorkspacesModel,
    ) { }

    /** A real folder, or "ungrouped", which is where profiles without a group live */
    canMoveSelectionTo (group: PartialProfileGroup<ProfileGroup>): boolean {
        return this.selection.active && (!!group.editable || group.id === 'ungrouped')
    }

    /**
     * Every selected profile into `target`, in one save. Planned before the
     * first write: `writeProfile()` does not save, so the tree cannot change
     * underneath. The batch goes to the top of the folder, or below
     * `insertAfterProfileId` when it landed on a row.
     */
    async moveSelection (target: PartialProfileGroup<ProfileGroup>, insertAfterProfileId: string|null = null): Promise<void> {
        if (!this.canMoveSelectionTo(target)) {
            return
        }
        // Tabby stores "no group" as an absent `group`
        const targetGroupValue = target.id === 'ungrouped' ? undefined : target.id
        const selected = this.selection.ids.peek()

        const moves: { profile: PartialProfile<Profile>, sourceGroupId: string }[] = []
        for (const group of this.tree.profileGroups) {
            // Already there: left in place rather than shuffled to the end
            if (group.id === target.id) {
                continue
            }
            for (const profile of group.profiles ?? []) {
                if (profile.id && selected.has(profile.id)) {
                    moves.push({ profile, sourceGroupId: group.id })
                }
            }
        }
        if (!moves.length) {
            this.selection.clear()
            return
        }

        for (const { profile } of moves) {
            profile.group = targetGroupValue
            await this.profiles.writeProfile(profile)
        }

        // The sources lose them, or their ids linger in the old orders
        const movedIds = new Set(moves.map(m => m.profile.id))
        for (const sourceGroupId of new Set(moves.map(m => m.sourceGroupId))) {
            const source = this.tree.profileGroups.find(g => g.id === sourceGroupId)
            await this.persistProfileOrder(sourceGroupId, (source?.profiles ?? []).filter(p => !movedIds.has(p.id)))
        }
        const remaining = (this.tree.profileGroups.find(g => g.id === target.id)?.profiles ?? []).filter(p => !movedIds.has(p.id))
        const anchor = insertAfterProfileId ? remaining.findIndex(p => p.id === insertAfterProfileId) : -1
        const ordered = [...remaining]
        ordered.splice(anchor + 1, 0, ...moves.map(m => m.profile))
        await this.persistProfileOrder(target.id, ordered)

        await this.config.save()
        const where = target.name || this.translate.instant('No group')
        this.selection.clear()
        this.selection.showNotice(
            moves.length > 1
                ? this.translate.instant('{count} profiles moved to "{where}"', { count: moves.length, where })
                : this.translate.instant('Profile moved to "{where}"', { where }),
        )
    }

    /** A drop on a view (Pinned, the search) does nothing, and keeps the selection for another try */
    async onProfileDrop (event: DropEvent<unknown, PartialProfile<Profile>[]>, target: PartialProfileGroup<ProfileGroup>): Promise<void> {
        if (!target.editable && target.id !== 'ungrouped') {
            return
        }
        const { from, to, sameList } = listsOf(event)
        const dragged = from.data[event.previousIndex]
        const batch = this.selection.size > 1 && this.selection.isSelected(dragged)

        // One row of a selection carries the whole selection out of its folder
        if (!sameList && batch) {
            await this.moveSelection(target, this.drag.hoveredProfileId.peek())
            return
        }

        if (sameList) {
            // One row or a selection lands below the row under the pointer
            const moving = batch ? this.selection.ids.peek() : new Set(dragged.id ? [dragged.id] : [])
            moveSelectionWithinArray(to.data, moving, event.currentIndex, this.drag.hoveredProfileId.peek())
            this.tree.touch()
        } else {
            transferArrayItem(from.data, to.data, event.previousIndex, event.currentIndex)
            this.tree.touch()
            dragged.group = target.id === 'ungrouped' ? undefined : target.id
            await this.profiles.writeProfile(dragged)
            // A profile can leave "Pinned", whose order describes nothing to write back
            const sourceGroupId = groupIdFromContainerId(from.id)
            if (!isSyntheticGroupId(sourceGroupId)) {
                await this.persistProfileOrder(sourceGroupId, from.data)
            }
        }
        await this.persistProfileOrder(target.id, to.data)
        void this.config.save()
    }

    async onGroupDrop (event: DropEvent<unknown, TreeGroup[]>, targetParentGroupId: string|null): Promise<void> {
        const { from, to, sameList } = listsOf(event)
        const dragged = from.data[event.previousIndex]
        if (!dragged.editable) {
            return
        }

        if (sameList) {
            // Dragged downwards, a folder never overlaps its target: the list reports a reorder
            const rescued = this.rescueTarget(dragged.id)
            if (rescued) {
                // Leaving this level: not recorded in its order
                await this.reparentDragged(dragged, rescued, targetParentGroupId, to.data.filter(g => g.id !== dragged.id))
                return
            }
            moveItemInArray(to.data, event.previousIndex, event.currentIndex)
            this.tree.touch()
            this.persistGroupOrder(targetParentGroupId, to.data)
            await this.config.save()
            return
        }

        if (targetParentGroupId) {
            const parent = this.tree.profileGroups.find(g => g.id === targetParentGroupId)
            if (!parent?.editable || this.isSelfOrDescendant(targetParentGroupId, dragged.id)) {
                return
            }
        }

        transferArrayItem(from.data, to.data, event.previousIndex, event.currentIndex)
        this.tree.touch()
        // Or its id lingers in its former parent's order
        this.persistGroupOrder(parentGroupIdFromGroupContainerId(from.id), from.data)
        await this.reparentDragged(dragged, targetParentGroupId, targetParentGroupId, to.data)
    }

    /**
     * Recreates the folder under its new parent, moves its profiles and
     * sub-folders over, then deletes the original; returns the new id.
     * `writeProfileGroup()` cannot move a folder, and assigning
     * `parentGroupId` corrupted real data. Reads `allGroups`, unfiltered:
     * the shown tree would orphan what the workspace hides.
     */
    async reparentGroup (
        groupId: string,
        meta: { name: string, icon?: string, color?: string },
        newParentGroupId: string|null,
        allGroups: PartialProfileGroup<ProfileGroup>[],
    ): Promise<string> {
        const fullGroup = allGroups.find(g => g.id === groupId)
        // Carried whole: listing fields once dropped `defaults`, which every profile of the folder inherits
        const { id: _id, profiles: _profiles, children: _children, ...carried } =
            (fullGroup ?? {}) as PartialProfileGroup<ProfileGroup> & { children?: unknown }
        const replacement = {
            ...carried,
            id: '',
            // From `meta`: the node as shown carries a rename made in this gesture
            name: meta.name,
            icon: meta.icon,
            color: meta.color,
            parentGroupId: newParentGroupId ?? undefined,
        } as PartialProfileGroup<ProfileGroup>
        await this.profiles.newProfileGroup(replacement, { genId: true })

        for (const profile of (fullGroup?.profiles ?? []).filter(p => !p.isTemplate)) {
            profile.group = replacement.id
            await this.profiles.writeProfile(profile)
        }
        for (const child of allGroups.filter(g => g.parentGroupId === groupId)) {
            await this.reparentGroup(child.id, child, replacement.id, allGroups)
        }

        // Migrate, then delete: hide and order state everywhere follows the new id
        this.ids.migrateGroup(groupId, replacement.id)
        await this.profiles.deleteProfileGroup((fullGroup ?? { id: groupId }) as PartialProfileGroup<ProfileGroup>)
        return replacement.id
    }

    private isSelfOrDescendant (candidateId: string, ancestorId: string): boolean {
        return isSelfOrDescendant(this.tree.snapshot.peek().raw, candidateId, ancestorId)
    }

    /** The folder really under the pointer, when nesting there is legal and not a no-op */
    private rescueTarget (draggedId: string): string|null {
        const hovered = this.drag.hoveredGroupId.peek()
        if (!hovered || hovered === draggedId) {
            return null
        }
        const target = this.tree.profileGroups.find(g => g.id === hovered)
        if (!target?.editable || this.isSelfOrDescendant(hovered, draggedId)) {
            return null
        }
        // Already its parent: a nest would pay a full recreate for nothing
        if (this.tree.snapshot.peek().raw.find(g => g.id === draggedId)?.parentGroupId === hovered) {
            return null
        }
        return hovered
    }

    private async reparentDragged (dragged: TreeGroup, newParentGroupId: string|null, orderParentId: string|null, siblings: TreeGroup[]): Promise<void> {
        const allGroups = await readProfileGroups(this.profiles, this.config)
        try {
            // The node is a clone; renamed so the order below records the new id, not a dead one
            dragged.id = await this.reparentGroup(dragged.id, dragged, newParentGroupId, allGroups)
        } catch (err) {
            // Not rethrown: the toast says it, and the save below keeps what did land
            console.error('[sidebarPlus] reparentGroup failed', err)
            this.notifications.error(this.translate.instant('Moving the folder failed'), String(err))
        }
        this.persistGroupOrder(orderParentId, siblings)
        await this.config.save()
    }

    private async persistProfileOrder (groupId: string, profiles: PartialProfile<Profile>[]): Promise<void> {
        // Before the write: pruning replaces the order maps
        this.ids.pruneOrders()
        const workspace = this.workspaces.active()
        if (workspace) {
            workspace.profileOrder ??= {}
            workspace.profileOrder[groupId] = profiles.map(p => p.id).filter((id): id is string => !!id)
            this.store().workspaces = this.workspaces.list.peek()
            return
        }
        await Promise.all(profiles.map((profile, index) => {
            if ((profile.weight ?? 0) === index) {
                return Promise.resolve()
            }
            profile.weight = index
            return this.profiles.writeProfile(profile)
        }))
    }

    private persistGroupOrder (parentGroupId: string|null, groups: TreeGroup[]): void {
        const key = parentGroupId ?? 'root'
        const orderedIds = groups.filter(g => g.editable).map(g => g.id)
        const store = this.store()
        this.ids.pruneOrders()
        const workspace = this.workspaces.active()
        if (workspace) {
            workspace.groupOrder ??= {}
            workspace.groupOrder[key] = orderedIds
            store.workspaces = this.workspaces.list.peek()
            return
        }
        // Reassigned: a nested in-place edit of the store never persists
        const groupOrder = store.groupOrder ?? {}
        groupOrder[key] = orderedIds
        store.groupOrder = groupOrder
    }

    private store (): Record<string, any> {
        this.config.store.sidebarPlus ??= {}
        return this.config.store.sidebarPlus
    }
}
