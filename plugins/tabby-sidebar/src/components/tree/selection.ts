import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import { field } from './state'

/** How long the selection bar acknowledges a move after the selection is gone */
export const SELECTION_NOTICE_MS = 3000

/**
 * The profile multi-selection, with a file manager's click semantics.
 *
 * Ids rather than profile objects: every config save rebuilds the tree from
 * clones, which would silently empty a set of references.
 */
export class SelectionModel {
    readonly ids = field(new Set<string>())
    /** Shown in the selection bar once a move landed: otherwise the bar just vanishes */
    readonly notice = field<string|null>(null)
    /** Where Shift+click extends from, within its own container */
    private anchor: { groupId: string, profileId: string }|null = null
    private noticeTimer: ReturnType<typeof setTimeout>|null = null

    get active (): boolean {
        return this.ids().size > 0
    }

    get size (): number {
        return this.ids().size
    }

    isSelected (profile: PartialProfile<Profile>): boolean {
        return !!profile.id && this.ids().has(profile.id)
    }

    clear (): void {
        if (!this.ids.peek().size) {
            return
        }
        this.ids.set(new Set())
        this.anchor = null
    }

    /** Plain click selects the row alone, Ctrl/Cmd toggles it, Shift extends from the anchor */
    click (profile: PartialProfile<Profile>, group: PartialProfileGroup<ProfileGroup>, event: MouseEvent): void {
        event.preventDefault()
        if (!profile.id) {
            return
        }
        const ids = this.ids.peek()
        if (event.shiftKey) {
            this.extendTo(profile, group)
        } else if (event.ctrlKey || event.metaKey) {
            this.toggle(profile, group)
        } else if (ids.size === 1 && ids.has(profile.id)) {
            // The gesture that made a selection undoes it
            this.clear()
        } else {
            this.ids.set(new Set([profile.id]))
            this.anchor = { groupId: group.id, profileId: profile.id }
        }
    }

    toggle (profile: PartialProfile<Profile>, group: PartialProfileGroup<ProfileGroup>): void {
        if (!profile.id) {
            return
        }
        const selected = new Set(this.ids.peek())
        if (selected.has(profile.id)) {
            selected.delete(profile.id)
        } else {
            selected.add(profile.id)
        }
        this.ids.set(selected)
        this.anchor = { groupId: group.id, profileId: profile.id }
    }

    /**
     * Within the anchor's container only: across containers "between A and B"
     * has no honest answer (Pinned repeats ids, a shut folder shows none), so
     * it degrades to a toggle.
     */
    extendTo (profile: PartialProfile<Profile>, group: PartialProfileGroup<ProfileGroup>): void {
        const anchor = this.anchor
        if (!anchor || anchor.groupId !== group.id) {
            this.toggle(profile, group)
            return
        }
        const profiles = group.profiles ?? []
        const from = profiles.findIndex(p => p.id === anchor.profileId)
        const to = profiles.findIndex(p => p.id === profile.id)
        if (from === -1 || to === -1) {
            this.toggle(profile, group)
            return
        }
        const selected = new Set(this.ids.peek())
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
            const id = profiles[i].id
            if (id) {
                selected.add(id)
            }
        }
        // The anchor stays: a second Shift+click re-extends from the same origin
        this.ids.set(selected)
    }

    showNotice (text: string): void {
        this.notice.set(text)
        if (this.noticeTimer) {
            clearTimeout(this.noticeTimer)
        }
        this.noticeTimer = setTimeout(() => {
            this.notice.set(null)
            this.noticeTimer = null
        }, SELECTION_NOTICE_MS)
    }

    dispose (): void {
        if (this.noticeTimer) {
            clearTimeout(this.noticeTimer)
            this.noticeTimer = null
        }
    }
}
