import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import type { SelectionModel } from './selection'
import { field } from './state'

/**
 * What lies under the pointer during a drag, measured live.
 *
 * Drop lists cache their rects at drag start while the reorder preview moves
 * rows by `transform`, so a folder dragged downwards never overlaps its target
 * and every downward nest became a root reorder; the drop handlers rescue it
 * from `hoveredGroupId`. A drag ends before its drop is reported, so the end
 * of a drag stops the tracking but keeps what was hovered for the drop.
 */
export class DragHoverModel {
    readonly draggedGroupId = field<string|null>(null)
    /** The folder whose row's lower half is under the pointer: "drop inside" */
    readonly hoveredGroupId = field<string|null>(null)
    readonly draggedProfileId = field<string|null>(null)
    /** The profile row under the pointer, where a multi-selection lands */
    readonly hoveredProfileId = field<string|null>(null)
    /** The foreign folder whose profile list the dragged profile entered, for the nest highlight */
    readonly targetGroupId = field<string|null>(null)
    /** Tells entering another folder apart from re-entering the source list */
    private sourceGroupId: string|null = null

    constructor (
        private selection: SelectionModel,
        private isSelfOrDescendant: (candidateId: string, ancestorId: string) => boolean,
    ) { }

    /** Whether document mouse moves matter: the view only forwards them then */
    get tracking (): boolean {
        return !!this.draggedGroupId.peek() || !!this.draggedProfileId.peek()
    }

    groupDragStarted (group: PartialProfileGroup<ProfileGroup>): void {
        this.draggedGroupId.set(group.id)
        this.hoveredGroupId.set(null)
    }

    groupDragEnded (): void {
        this.draggedGroupId.set(null)
    }

    /** Dragging a row outside the selection drops the selection, as a right-click outside it does */
    profileDragStarted (profile: PartialProfile<Profile>): void {
        if (!this.selection.isSelected(profile)) {
            this.selection.clear()
        }
        this.draggedProfileId.set(profile.id ?? null)
        this.hoveredProfileId.set(null)
        this.sourceGroupId = profile.group ?? 'ungrouped'
        this.targetGroupId.set(null)
    }

    /** The target only drives the highlight, so it goes at once */
    profileDragEnded (): void {
        this.draggedProfileId.set(null)
        this.targetGroupId.set(null)
    }

    listEntered (group: PartialProfileGroup<ProfileGroup>): void {
        this.targetGroupId.set(group.id)
    }

    listExited (group: PartialProfileGroup<ProfileGroup>): void {
        if (this.targetGroupId.peek() === group.id) {
            this.targetGroupId.set(null)
        }
    }

    pointerMoved (x: number, y: number): void {
        if (this.draggedGroupId.peek()) {
            this.updateHoveredGroup(x, y)
        }
        if (this.draggedProfileId.peek()) {
            this.updateHoveredProfile(x, y)
        }
    }

    /** The other rows of a multi-selection drag fold away, so the batch visibly leaves together */
    isHiddenWhileDragging (profile: PartialProfile<Profile>): boolean {
        const dragged = this.draggedProfileId()
        return !!dragged && this.selection.size > 1 && profile.id !== dragged && this.selection.isSelected(profile)
    }

    /** Whether a folder row shows the "drop inside" highlight */
    isNestTarget (group: PartialProfileGroup<ProfileGroup>): boolean {
        const draggedGroup = this.draggedGroupId()
        if (draggedGroup) {
            return this.hoveredGroupId() === group.id &&
                group.id !== draggedGroup &&
                !!group.editable &&
                !this.isSelfOrDescendant(group.id, draggedGroup)
        }
        if (this.draggedProfileId()) {
            return this.targetGroupId() === group.id &&
                group.id !== this.sourceGroupId &&
                (!!group.editable || group.id === 'ungrouped')
        }
        return false
    }

    /** The upper half keeps meaning "reorder next to it", as the resting drop zones do */
    private updateHoveredGroup (x: number, y: number): void {
        const row = rowUnderPointer(x, y, 'data-group-id', this.draggedGroupId.peek())
        const rect = row?.getBoundingClientRect()
        this.hoveredGroupId.set(row && rect && y >= rect.top + rect.height / 2 ? row.dataset.groupId ?? null : null)
    }

    /** By hit test: the drop index the list reports did not match the row pointed at */
    private updateHoveredProfile (x: number, y: number): void {
        const row = rowUnderPointer(x, y, 'data-profile-id', this.draggedProfileId.peek())
        if (row) {
            this.hoveredProfileId.set(row.dataset.profileId ?? null)
            return
        }
        // The travelling rows are `visibility: hidden`, invisible to the hit
        // test, yet the drop anchors on them: measure those few only
        for (const candidate of Array.from(document.querySelectorAll<HTMLElement>('.sidebar-plus-tree a.tree-item.drag-hidden[data-profile-id]'))) {
            const rect = candidate.getBoundingClientRect()
            if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                this.hoveredProfileId.set(candidate.dataset.profileId ?? null)
                return
            }
        }
        this.hoveredProfileId.set(null)
    }
}

/**
 * The tree row under the point whose id is not `skipId`. `elementsFromPoint`
 * rather than `elementFromPoint`: the drop-zone overlays cover half a row and
 * would answer instead of it.
 */
export function rowUnderPointer (x: number, y: number, attribute: 'data-group-id'|'data-profile-id', skipId: string|null): HTMLElement|null {
    for (const element of document.elementsFromPoint(x, y)) {
        const row = element.closest<HTMLElement>(`.sidebar-plus-tree a.tree-item[${attribute}]`)
        if (!row) {
            continue
        }
        const id = attribute === 'data-group-id' ? row.dataset.groupId : row.dataset.profileId
        if (id && id !== skipId) {
            return row
        }
    }
    return null
}
