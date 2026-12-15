import type { ConfigService } from 'tabby-core'
import { buildTagPills, cleanTags, TagPill } from '../../profileTags'
import { SidebarSettings } from './settings'
import { field } from './state'

/**
 * Notes and tags on profiles and folders, kept in the config under
 * `sidebarPlus.profileNotes`/`profileTags`.
 *
 * Every write rebuilds and reassigns its map: a nested in-place mutation
 * never persists. None of the writers save, the caller does.
 */
export class Annotations {
    /** profileId → its pills, rebuilt on config changes so a row only does a lookup */
    readonly tagPills = field(new Map<string, TagPill[]>())

    constructor (
        private config: ConfigService,
        private settings: SidebarSettings,
    ) { }

    /** Not inherited: a folder's note repeated on each of its profiles would be noise */
    noteFor (id: string|undefined): string {
        return id ? (this.config.store.sidebarPlus?.profileNotes?.[id] ?? '') : ''
    }

    /** Switching notes off takes the badges, and keeps the notes for when it comes back */
    hasNote (id: string|undefined): boolean {
        return this.settings.showNotes && !!this.noteFor(id)
    }

    /** An emptied note leaves no key rather than an empty string */
    setNote (id: string, text: string): void {
        const all = { ...this.notes() }
        if (text.trim()) {
            all[id] = text
        } else {
            delete all[id]
        }
        this.store().profileNotes = all
    }

    /** The same note on a second id, for a duplicate */
    copyNote (fromId: string|undefined, toId: string|undefined): void {
        const text = this.noteFor(fromId)
        if (text && toId) {
            this.store().profileNotes = { ...this.notes(), [toId]: text }
        }
    }

    /** Carries a note to a folder's new id, or drops it with `newId` null */
    moveNote (oldId: string, newId: string|null): void {
        const all = { ...this.notes() }
        if (!(oldId in all)) {
            return
        }
        if (newId) {
            all[newId] = all[oldId]
        }
        delete all[oldId]
        this.store().profileNotes = all
    }

    /** The stored tags, shown or not; rows read `tagPills` instead */
    tagsFor (id: string|undefined): string[] {
        return id ? cleanTags(this.config.store.sidebarPlus?.profileTags?.[id]) : []
    }

    hasTags (id: string|undefined): boolean {
        return this.tagsFor(id).length > 0
    }

    /** An emptied list drops its key */
    setTags (id: string, tags: string[]): void {
        const current: Record<string, string[]> = this.config.store.sidebarPlus?.profileTags ?? {}
        const clean = cleanTags(tags)
        if (!clean.length && !(id in current)) {
            return
        }
        const all = { ...current }
        if (clean.length) {
            all[id] = clean
        } else {
            delete all[id]
        }
        this.store().profileTags = all
    }

    refreshTagPills (): void {
        this.tagPills.set(buildTagPills(this.config.store.sidebarPlus?.profileTags, this.settings.showTags))
    }

    private store (): Record<string, any> {
        this.config.store.sidebarPlus ??= {}
        return this.config.store.sidebarPlus
    }

    private notes (): Record<string, string> {
        return this.config.store.sidebarPlus?.profileNotes ?? {}
    }
}
