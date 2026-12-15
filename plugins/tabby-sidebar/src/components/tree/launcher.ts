import {
    AppService, NotificationsService, PartialProfile, Profile, ProfilesService, SplitTabComponent, TabsService, TranslateService,
} from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import type { SidebarPlusNoticesService } from '../../notices.service'
import type { SidebarPlusSnippetsService } from '../../snippets.service'
import type { RecentProfilesModel } from './recentProfiles'
import type { SidebarSettings } from './settings'

/** Opens profiles: tinted by the active workspace, recorded as recent, with a word on unanswered snippet variables */
export class Launcher {
    /** What `noticeUnansweredVariables()` already said this session */
    private readonly variableNoticesShown = new Set<string>()

    constructor (
        private app: AppService,
        private profiles: ProfilesService,
        private tabs: TabsService,
        private notifications: NotificationsService,
        private notices: SidebarPlusNoticesService,
        private translate: TranslateService,
        private snippets: SidebarPlusSnippetsService,
        private settings: SidebarSettings,
        private recent: RecentProfilesModel,
        private activeWorkspace: () => SidebarWorkspace|null,
    ) { }

    async launch<P extends Profile> (profile: PartialProfile<P>): Promise<any> {
        this.noticeUnansweredVariables(profile)
        this.record(profile)
        return this.profiles.launchProfile(this.withWorkspaceColor(profile))
    }

    /**
     * In a new pane next to the active tab's focused one, as Tabby's own split
     * does with a duplicate; a plain tab when the active tab is no split.
     */
    async launchInSplit (profile: PartialProfile<Profile>): Promise<void> {
        const active = this.app.activeTab
        if (!(active instanceof SplitTabComponent)) {
            await this.launch(profile)
            return
        }
        this.noticeUnansweredVariables(profile)
        this.record(profile)
        const params = await this.profiles.newTabParametersForProfile(this.withWorkspaceColor(profile))
        if (!params) {
            return
        }
        const tab = this.tabs.create(params)
        await active.addTab(tab, active.getFocusedTab(), this.settings.searchSplitSide)
    }

    /**
     * A folder's direct profiles, a tab each. No recursion, splits or
     * broadcast input: all three were declined on 2026-08-03.
     */
    async launchAll (profiles: PartialProfile<Profile>[], emptyNotice: boolean): Promise<void> {
        if (!profiles.length) {
            if (emptyNotice) {
                this.notifications.notice(this.translate.instant('This folder contains no profile to launch'))
            }
            return
        }
        await Promise.all(this.profiles.prepareLaunchBatch(profiles).map(profile => this.launch(profile)))
    }

    /** Quick connects (and a template asking for its host) come through `quickConnected$` */
    private record (profile: PartialProfile<Profile>): void {
        if (profile.id && !this.profiles.isQuickConnectProfile(profile)) {
            this.recent.record(profile.id)
        }
    }

    /**
     * The active workspace's colour for a profile with none of its own, on a
     * clone: the tree's profiles must never be mutated. Tabby forwards a
     * profile's `color` to its tab.
     */
    private withWorkspaceColor<P extends Profile> (profile: PartialProfile<P>): PartialProfile<P> {
        const workspace = this.activeWorkspace()
        if (!workspace?.color || profile.color) {
            return profile
        }
        const tinted = structuredClone(profile)
        tinted.color = workspace.color
        return tinted
    }

    /**
     * Says on launch that snippets of this profile wait on a value. Keyed on
     * the missing set rather than the profile: a changed snippet speaks up
     * again, a folder-wide launch does not stack toasts.
     */
    private noticeUnansweredVariables (profile: PartialProfile<Profile>): void {
        if (!this.settings.showSnippets) {
            return
        }
        const missing = this.snippets.unansweredFor(profile)
        if (!missing.length) {
            return
        }
        // Per snippet: the same placeholder can mean two things in two commands
        const detail = missing
            .map(entry => `${entry.snippet} : ${entry.names.map(name => `{{${name}}}`).join(', ')}`)
            .join(' · ')
        const key = `${profile.id ?? ''}|${detail}`
        if (this.variableNoticesShown.has(key)) {
            return
        }
        this.variableNoticesShown.add(key)
        this.notices.notice(
            this.translate.instant('Variables to fill in on "{name}"', { name: profile.name }),
            this.translate.instant('{detail}: right-click the profile, "Snippets", then the snippet settings button.', { detail }),
        )
    }
}
