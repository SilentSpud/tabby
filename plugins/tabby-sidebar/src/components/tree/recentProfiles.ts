import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import { field } from './state'

/** A recent launch: a profile id, or a quick connect's own profile, which has no id to point at */
export type RecentEntry = string | PartialProfile<Profile>

export const MAX_RECENT_PROFILES = 5

export function recentEntryKey (entry: RecentEntry): string {
    return typeof entry === 'string' ? entry : `quick:${entry.type}:${JSON.stringify(entry.options ?? {})}`
}

function loadEntries (): RecentEntry[] {
    try {
        const raw = window.localStorage.sidebarPlusRecentProfiles
        if (!raw) {
            return []
        }
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is RecentEntry => typeof entry === 'string' || typeof entry?.type === 'string' && typeof entry?.name === 'string')
            : []
    } catch {
        // Hand-edited or an older format: start empty rather than fail the sidebar
        return []
    }
}

/**
 * The "Recently launched" block: the last profiles launched, most recent
 * first, deduplicated.
 *
 * In localStorage rather than the config: what was last opened is
 * per-machine and should not follow a synced config. Not filtered by
 * workspace, since a launch is a fact of the app.
 */
export class RecentProfilesModel {
    readonly entries = field<RecentEntry[]>(loadEntries())
    readonly collapsed = field(window.localStorage.sidebarPlusRecentProfilesCollapsed === 'true')

    /** `enabled`: switching the block off stops the recording, not only the display */
    constructor (private enabled: () => boolean) { }

    /** Quick connects come through `recordQuickConnect()` instead */
    record (profileId: string): void {
        this.push(profileId)
    }

    recordQuickConnect (profile: PartialProfile<Profile>): void {
        const entry: PartialProfile<Profile> = structuredClone(profile)
        delete entry.id
        // localStorage is plain text: a password stays in the keychain or vault
        delete (entry.options as Record<string, unknown>|undefined)?.password
        this.push(entry)
    }

    /**
     * The entries resolved against the tree's unfiltered groups, which hold
     * provider profiles that `config.store.profiles` lacks. An id that does not
     * resolve is skipped, not forgotten: its provider may list it again.
     */
    resolve (groups: PartialProfileGroup<ProfileGroup>[]): PartialProfile<Profile>[] {
        const entries = this.entries()
        if (!this.enabled() || !entries.length) {
            return []
        }
        const byId = new Map<string, PartialProfile<Profile>>()
        for (const group of groups) {
            for (const profile of group.profiles ?? []) {
                if (profile.id) {
                    byId.set(profile.id, profile)
                }
            }
        }
        const resolved: PartialProfile<Profile>[] = []
        for (const entry of entries) {
            const profile = typeof entry === 'string' ? byId.get(entry) : entry
            if (profile) {
                resolved.push(profile)
            }
        }
        return resolved
    }

    toggle (): void {
        this.setCollapsed(!this.collapsed.peek())
    }

    setCollapsed (collapsed: boolean): void {
        this.collapsed.set(collapsed)
        window.localStorage.sidebarPlusRecentProfilesCollapsed = collapsed
    }

    private push (entry: RecentEntry): void {
        if (!this.enabled()) {
            return
        }
        const key = recentEntryKey(entry)
        const entries = [entry, ...this.entries.peek().filter(existing => recentEntryKey(existing) !== key)].slice(0, MAX_RECENT_PROFILES)
        this.entries.set(entries)
        window.localStorage.sidebarPlusRecentProfiles = JSON.stringify(entries)
    }
}
