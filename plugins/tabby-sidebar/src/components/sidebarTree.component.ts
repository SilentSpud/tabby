import { Subscription } from 'rxjs'
import {
    Inject,
    Optional,
    Injectable,
    Injector,
    ModalService,
    SETTINGS_TAB,
    AppService,
    ConfigService,
    HostAppService,
    HostWindowService,
    HotkeysService,
    NotificationsService,
    PartialProfile,
    PlatformService,
    PartialProfileGroup,
    Profile,
    ProfileGroup,
    ProfileProvider,
    ProfilesService,
    TabsService,
    TranslateService,
} from 'tabby-core'
import { BaseTerminalTabComponent, ForwardedPortConfig, SSHTabComponent } from '../host'
import { settingsTabRequest } from './settingsTab.component.tsx'
import { SIDEBAR_SETTINGS_TAB_ID } from '../settings'
import { SnippetsModal, SnippetsModalResult } from './snippetsModal.component.tsx'
import { NoteModal } from './noteModal.component.tsx'
import { TagsModal } from './tagsModal.component.tsx'
import { PasteGroupModal, PasteResolution } from './pasteGroupModal.component.tsx'
import { FolderTransferDestination, FolderTransferModal } from './folderTransferModal.component.tsx'
import { TunnelsModal } from './tunnelsModal.component.tsx'
import { IconPickerModal } from './iconPickerModal.component.tsx'
import { ReactiveController } from '../reactive'
import { changeZone } from '../zone'

/**
 * A live forward as the session holds it. The `ForwardedPort` class is not
 * exported by the vendored typings' index — borrowed through the one member
 * that publicly exposes it.
 */
import { SidebarSnippet, SidebarWorkspace } from '../configProvider'
import { SidebarPlusSnippetsService } from '../snippets.service'
import { SidebarPlusNoticesService } from '../notices.service'
import { COLLAPSE_SIDEBAR_HOTKEY, FOCUS_FILTER_HOTKEY, TOGGLE_SIDEBAR_HOTKEY } from '../hotkeys'
import { SidebarPlusVisibilityService } from '../visibility.service'
import { SidebarPlusPingService } from '../ping.service'
import { focusTab, getAllOpenTabs } from '../tabs'
import { readProfileGroups } from '../profileGroups'
import { buildPayload, countPayload, describePurge, isEmptyReport, parsePayload, PurgeLevel, PurgeReport, SharedGroup } from '../groupShare'
import { parseTagsInput } from '../profileTags'
import { openProfileModal, PROFILE_MODAL_UNAVAILABLE } from '../profileModal'
import { TranslatableMessage } from '../i18nMessage'
import { TreeModel } from './tree/treeModel'
import { WorkspacesModel } from './tree/workspaces'
import { TreeDrop } from './tree/treeDrop'
import { Launcher } from './tree/launcher'
import { SidebarSettings } from './tree/settings'
import { ActiveSessionsModel } from './tree/activeSessions'
import { RecentProfilesModel } from './tree/recentProfiles'
import { SelectionModel } from './tree/selection'
import { SidebarLayout } from './tree/layout'
import { DragHoverModel } from './tree/dragState'
import { Annotations } from './tree/annotations'
import { isSelfOrDescendant, TreeIds } from './tree/treeIds'
import { isBuiltinFolderProfile } from './tree/treeShape'
import { CollapsableProfileGroup, ProfileBackedTab, TreeGroup } from './tree/types'

/**
 * The sidebar's logic: what the Angular component was, minus Angular. The
 * view is `sidebarTree.view.tsx`, which reads this controller's fields
 * directly (see ReactiveController for how that stays reactive), hands it
 * its DOM elements, and calls `ngOnInit()`/`ngOnDestroy()` at the matching moments.
 */
@Injectable()
export class SidebarPlusTreeComponent extends ReactiveController {
    /** What the view renders, see TreeModel */
    get rootGroups (): PartialProfileGroup<ProfileGroup>[] {
        return this.tree.rootGroups()
    }

    private hotkeySubscription: Subscription|null = null

    contextMenuWorkspace: SidebarWorkspace|null = null
    newWorkspaceName = ''
    renameWorkspaceValue = ''
    private quickConnectSubscription: Subscription|null = null

    ////// RECENT PROFILES //////
    readonly recent: RecentProfilesModel

    /** The "Recently launched" block, resolved against the unfiltered tree */
    get recentProfiles (): PartialProfile<Profile>[] {
        return this.recent.resolve(this.tree.snapshot().raw)
    }

    private configSubscription: Subscription|null = null

    contextMenuGroup: PartialProfileGroup<CollapsableProfileGroup>|null = null
    contextMenuProfile: PartialProfile<Profile>|null = null
    contextMenuRoot = false
    contextMenuX = 0
    contextMenuY = 0
    contextMenuMode:
        'menu'|'createGroup'|'createProfile'|'confirmDeleteProfile'|'rename'|
        'workspaceMenu'|'createWorkspace'|'renameWorkspace'|'confirmDeleteWorkspace'|'workspaceColor'
        = 'menu'

    /** The switcher menu of 'dropdown' mode (workspaceSelectorMode), a Kobalte menu */
    workspaceSwitcherOpen = false

    newGroupName = ''
    renameValue = ''
    profileTemplates: { provider: ProfileProvider<Profile>, template: PartialProfile<Profile> }[] = []
    /** The Built-in folder's profiles, offered as starting points beside the templates. */
    builtinProfileTemplates: { provider: ProfileProvider<Profile>, template: PartialProfile<Profile> }[] = []
    /** Whether the picker's "Local session" entry is expanded. */
    builtinTemplatesExpanded = false

    // One getter per value of `contextMenuMode`, so the view never spells the string out
    get isMenuMode (): boolean {
        return this.contextMenuMode === 'menu'
    }

    get isCreateGroupMode (): boolean {
        return this.contextMenuMode === 'createGroup'
    }

    get isCreateProfileMode (): boolean {
        return this.contextMenuMode === 'createProfile'
    }

    get isConfirmDeleteProfileMode (): boolean {
        return this.contextMenuMode === 'confirmDeleteProfile'
    }

    get isRenameMode (): boolean {
        return this.contextMenuMode === 'rename'
    }

    get isWorkspaceMenuMode (): boolean {
        return this.contextMenuMode === 'workspaceMenu'
    }

    get isCreateWorkspaceMode (): boolean {
        return this.contextMenuMode === 'createWorkspace'
    }

    get isRenameWorkspaceMode (): boolean {
        return this.contextMenuMode === 'renameWorkspace'
    }

    get isConfirmDeleteWorkspaceMode (): boolean {
        return this.contextMenuMode === 'confirmDeleteWorkspace'
    }

    get isWorkspaceColorMode (): boolean {
        return this.contextMenuMode === 'workspaceColor'
    }

    constructor (
        private config: ConfigService,
        private profilesService: ProfilesService,
        private app: AppService,
        tabsService: TabsService,
        private notifications: NotificationsService,
        private modals: ModalService,
        private platform: PlatformService,
        hostApp: HostAppService,
        hostWindow: HostWindowService,
        private hotkeys: HotkeysService,
        ping: SidebarPlusPingService,
        private visibility: SidebarPlusVisibilityService,
        private snippets: SidebarPlusSnippetsService,
        // Not `notifications` for anything the user has to read: Tabby's
        // `notice()` hard-codes a one-second timeout, which is gone before it
        // is seen. See notices.service.ts.
        private notices: SidebarPlusNoticesService,
        @Inject(ProfileProvider) private profileProviders: ProfileProvider<Profile>[],
        injector: Injector,
        private translate: TranslateService,
        @Optional() @Inject(SETTINGS_TAB) private settingsTab: any,
    ) {
        super()
        this.settings = new SidebarSettings(config, hostApp, hostWindow)
        this.annotations = new Annotations(config, this.settings)
        this.ids = new TreeIds(config, snippets, this.annotations, () => this.tree.snapshot.peek().raw)
        this.layout = new SidebarLayout(visibility)
        this.recent = new RecentProfilesModel(() => this.settings.showRecentProfiles)
        this.sessions = new ActiveSessionsModel(app, platform, injector, ping, visibility, notices, translate, this.settings, {
            openTunnels: profile => {
                this.contextMenuProfile = profile
                void this.openProfileTunnels()
            },
            openProfilesChanged: () => {
                if (this.narrowedToOpen) {
                    this.tree.narrowingChanged()
                }
            },
            // What the controller reads off the open tabs, the context menu's entries
            tabsChanged: () => this.$changed(),
        })
        this.workspaces = new WorkspacesModel(config, platform, notices, translate, this.settings, () => this.tree.snapshot())
        this.launcher = new Launcher(app, profilesService, tabsService, notifications, notices, translate, snippets, this.settings, this.recent, () => this.workspaces.active())
        this.tree = new TreeModel(config, profilesService, translate, snippets, this.settings, this.annotations, this.workspaces,
            id => this.sessions.isOpen(id), (profile, split) => split ? this.launcher.launchInSplit(profile) : this.launcher.launch(profile))
        this.drop = new TreeDrop(config, profilesService, notifications, translate, this.ids, this.selection, this.drag, this.tree, this.workspaces)
    }

    readonly drop: TreeDrop

    readonly workspaces: WorkspacesModel
    readonly tree: TreeModel
    readonly launcher: Launcher

    readonly settings: SidebarSettings
    readonly annotations: Annotations
    private readonly ids: TreeIds
    readonly layout: SidebarLayout
    /** What is open: connection dots, active sessions and tunnels */
    readonly sessions: ActiveSessionsModel

    private zone = changeZone(() => this.$changed())

    /**
     * Translates a `{ message, params }` handed back by a module with no
     * injector access of its own — `profileModal.ts`, `groupShare.ts`,
     * `workspaceShare.ts`, `svgSanitizer.ts` —, where it is shown.
     */
    private tMsg (msg: TranslatableMessage): string {
        return this.translate.instant(msg.message, msg.params)
    }

    /**
     * `describePurge()`'s clauses, translated and joined — the sentence that
     * function used to build itself before it lost injector access. Empty
     * string when nothing was taken out, same as before.
     */
    private describePurgeText (report: PurgeReport): string {
        return describePurge(report).map(part => this.tMsg(part)).join(', ')
    }

    async ngOnInit (): Promise<void> {
        this.annotations.refreshTagPills()
        await this.tree.start()
        // Dropped on destroy: the sidebar is unmounted when switched off
        this.configSubscription = this.config.changed$.subscribe(() => {
            // First: switching a block off can change what the build reads
            this.reconcileHiddenBlocks()
            // Before the rows are rebuilt, so they come back with their pills
            this.annotations.refreshTagPills()
            void this.tree.configChanged()
        })

        // hotkey$, not unfilteredHotkey$: the filtered stream stays quiet while
        // a text field holds the focus, which is what keeps this from firing
        // while the user is typing in the filter field it would focus.
        this.hotkeySubscription = this.hotkeys.hotkey$.subscribe(id => {
            if (id === FOCUS_FILTER_HOTKEY) {
                this.focusFilter()
            } else if (id === TOGGLE_SIDEBAR_HOTKEY) {
                this.visibility.toggle()
            } else if (id === COLLAPSE_SIDEBAR_HOTKEY) {
                this.visibility.toggleCollapsed()
            }
        })

        this.sessions.start()
        this.quickConnectSubscription = this.profilesService.quickConnected$.subscribe(profile => {
            this.recent.recordQuickConnect(profile)
        })
    }

    ngOnDestroy (): void {
        this.layout.dispose()
        this.sessions.dispose()
        this.configSubscription?.unsubscribe()
        this.hotkeySubscription?.unsubscribe()
        this.quickConnectSubscription?.unsubscribe()
        this.selection.dispose()
    }

    launchProfile<P extends Profile> (profile: PartialProfile<P>): Promise<any> {
        return this.launcher.launch(profile)
    }

    /** The whole row: a relaunch, nothing else */
    launchRecentProfile (profile: PartialProfile<Profile>, event: MouseEvent): void {
        event.preventDefault()
        void this.launchProfile(profile)
    }

    async launchProfileFromMenu (profile: PartialProfile<Profile>): Promise<void> {
        this.closeContextMenu()
        await this.launchProfile(profile)
    }

    /** "Open selected" shows only on a selected row's menu: right-clicking outside the selection clears it. */
    get canLaunchSelection (): boolean {
        return this.selection.ids().size > 1 && !!this.contextMenuProfile && this.selection.isSelected(this.contextMenuProfile)
    }

    /** Launches every selected profile in tree order, each in its own tab — the multi-select twin of launchGroupSessions(). */
    async launchSelectedProfiles (): Promise<void> {
        this.closeContextMenu()
        const seen = new Set<string>()
        const profiles: PartialProfile<Profile>[] = []
        for (const group of this.tree.profileGroups) {
            for (const profile of group.profiles ?? []) {
                if (profile.id && this.selection.ids().has(profile.id) && !seen.has(profile.id)) {
                    seen.add(profile.id)
                    profiles.push(profile)
                }
            }
        }
        this.selection.clear()
        await Promise.all(profiles.map(profile => this.launchProfile(profile)))
    }

    /** The context menu profile's live tab, for "Go to open tab". */
    get contextMenuOpenTab (): SSHTabComponent|null {
        return this.contextMenuProfile ? this.sessions.liveTabFor(this.contextMenuProfile) : null
    }

    goToOpenTab (): void {
        const tab = this.contextMenuOpenTab
        this.closeContextMenu()
        if (tab) {
            focusTab(this.app, tab)
        }
    }

    /**
     * Launches the group's direct profiles, each in its own tab.
     *
     * No recursion into sub-groups, no split panes, no synced multi-input —
     * and none of the three is a gap left for later. They were the whole of
     * the "Group Exec" roadmap item, and all three were declined on 2026-08-03
     * once put as a question: recursion because forty sessions leave as easily
     * as four, splits because they only read well on the few servers one would
     * not have targeted a whole folder for, and broadcast because typing into
     * twelve production machines must not be a side effect of "open
     * everything". Tabby's own multi-input remains reachable by its hotkeys,
     * which is where it belongs.
     */
    async launchGroupSessions (group: PartialProfileGroup<CollapsableProfileGroup>): Promise<void> {
        this.closeContextMenu()
        await this.launcher.launchAll(group.profiles ?? [], true)
    }

    /**
     * Puts the cursor in the filter field, selecting whatever is already in it
     * so a second search overwrites the first instead of appending to it.
     * Deferred one turn because the field is only rendered on the change
     * detection pass that follows.
     */
    focusFilter (): void {
        if (!this.settings.showFilter) {
            return
        }
        this.zone.run(() => {
            // A field on a hidden sidebar cannot take the focus; asking for
            // it is asking to see the sidebar.
            this.visibility.setHidden(false)
            this.showHiddenPanel = false
        })
        setTimeout(() => {
            this.tree.filterInput?.focus()
            this.tree.filterInput?.select()
        })
    }

    get filtering (): boolean {
        return this.tree.filtering
    }

    ////// WORKSPACES //////
    get activeWorkspace (): SidebarWorkspace|null {
        return this.workspaces.active()
    }

    get activeWorkspaceId (): string {
        return this.workspaces.activeId()
    }

    get activeOnly (): boolean {
        return this.workspaces.activeOnly()
    }

    get showHiddenPanel (): boolean {
        return this.workspaces.hiddenPanel()
    }

    set showHiddenPanel (on: boolean) {
        this.workspaces.hiddenPanel.set(on)
    }

    selectWorkspace (id: string): void {
        this.workspaces.select(id)
        this.closeContextMenu()
        this.workspaceSwitcherOpen = false
        void this.tree.refresh()
    }

    /** The language's table loads after the config save that switched it: the "Pinned" folder's name waits for it */
    onLanguageChanged (): void {
        void this.tree.refreshKeepingView()
    }

    /**
     * Opens the Rename/Icon/Color/Copy/Delete menu for one
     * workspace, anchored at `event.clientX/Y`. One call site in the .pug: a
     * tab's own `(contextmenu)` in tabs mode, where at-the-cursor is the OS
     * convention. List mode offers the same actions in the switcher menu's
     * Manage submenu (targetWorkspaceFromSwitcher()).
     */
    onWorkspaceTabContextMenu (event: MouseEvent, workspace: SidebarWorkspace): void {
        event.preventDefault()
        event.stopPropagation()
        this.contextMenuGroup = null
        this.contextMenuProfile = null
        this.contextMenuRoot = false
        this.contextMenuWorkspace = workspace
        this.contextMenuMode = 'workspaceMenu'
        this.contextMenuX = event.clientX
        this.contextMenuY = event.clientY
    }

    openCreateWorkspacePrompt (event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        this.contextMenuWorkspace = null
        this.contextMenuMode = 'createWorkspace'
        this.newWorkspaceName = ''
        this.contextMenuX = event.clientX
        this.contextMenuY = event.clientY
    }

    /**
     * Points the popups at a workspace picked from the switcher menu ('dropdown'
     * mode), or at a new one when `workspace` is null. They open under the
     * switcher bar rather than where the menu was.
     */
    targetWorkspaceFromSwitcher (workspace: SidebarWorkspace|null, anchor: { x: number, y: number }): void {
        this.contextMenuGroup = null
        this.contextMenuProfile = null
        this.contextMenuRoot = false
        this.contextMenuWorkspace = workspace
        this.contextMenuX = anchor.x
        this.contextMenuY = anchor.y
    }

    /** The switcher-side twin of openCreateWorkspacePrompt() */
    openCreateWorkspaceFromSwitcher (anchor: { x: number, y: number }): void {
        this.targetWorkspaceFromSwitcher(null, anchor)
        this.contextMenuMode = 'createWorkspace'
        this.newWorkspaceName = ''
    }

    async createWorkspace (): Promise<void> {
        const id = await this.workspaces.create(this.newWorkspaceName)
        if (id) {
            this.closeContextMenu()
            this.selectWorkspace(id)
        }
    }

    async importWorkspaceFromClipboard (): Promise<void> {
        if (await this.workspaces.importFromClipboard()) {
            this.closeContextMenu()
            await this.tree.refresh()
        }
    }

    openRenameWorkspacePrompt (): void {
        this.renameWorkspaceValue = this.contextMenuWorkspace?.name ?? ''
        this.contextMenuMode = 'renameWorkspace'
    }

    async confirmRenameWorkspace (): Promise<void> {
        if (this.contextMenuWorkspace && await this.workspaces.rename(this.contextMenuWorkspace.id, this.renameWorkspaceValue)) {
            this.closeContextMenu()
        }
    }

    confirmDeleteWorkspacePrompt (): void {
        this.contextMenuMode = 'confirmDeleteWorkspace'
    }

    async deleteWorkspace (): Promise<void> {
        if (!this.contextMenuWorkspace) {
            return
        }
        const id = this.contextMenuWorkspace.id
        await this.workspaces.remove(id)
        this.closeContextMenu()
        if (this.workspaces.activeId.peek() === id) {
            this.selectWorkspace('all')
        }
    }

    copyWorkspace (): void {
        const workspace = this.contextMenuWorkspace
        this.closeContextMenu()
        if (workspace) {
            this.workspaces.copy(workspace)
        }
    }

    /** Always the active workspace; the entry is not offered on "All" */
    async hideInActiveWorkspace (): Promise<void> {
        if (await this.workspaces.hide({ profile: this.contextMenuProfile, group: this.contextMenuGroup })) {
            this.closeContextMenu()
        }
    }

    get hiddenGroupsInWorkspace (): PartialProfileGroup<ProfileGroup>[] {
        return this.workspaces.hiddenGroups()
    }

    get hiddenProfilesInWorkspace (): PartialProfile<Profile>[] {
        return this.workspaces.hiddenProfiles()
    }

    restoreGroupInWorkspace (group: PartialProfileGroup<ProfileGroup>): Promise<void> {
        return this.workspaces.restoreGroup(group)
    }

    restoreProfileInWorkspace (profile: PartialProfile<Profile>): Promise<void> {
        return this.workspaces.restoreProfile(profile)
    }

    ////// PER-BLOCK SWITCHES //////

    /**
     * Puts the sidebar back into a coherent state after a block is switched
     * off, so that nothing keeps acting through a control that is gone.
     *
     * Called from the `config.changed$` path. Each case is a state that would
     * otherwise be unreachable *and* unexplainable: a workspace still filtering
     * the tree with no tab bar to switch away from it, a filter still hiding
     * rows with no field showing why.
     */
    private reconcileHiddenBlocks (): void {
        this.workspaces.reconcile()
        if (!this.settings.showFilter && this.tree.filter.peek()) {
            void this.tree.setFilter('')
        }
    }

    /** Whether document mouse moves matter right now (a drag or a resize); the view only forwards them then. */
    get tracksPointer (): boolean {
        return this.drag.tracking || this.layout.resizing.peek()
    }

    onMouseMove (event: MouseEvent): void {
        this.drag.pointerMoved(event.clientX, event.clientY)
        this.layout.resizeTo(event.clientX)
    }

    stopResize (): void {
        this.layout.stopResize()
    }

    ////// GROUP COLLAPSING //////
    toggleGroupCollapse (group: TreeGroup): void {
        this.tree.toggleCollapse(group)
    }

    get anyGroupExpanded (): boolean {
        return this.tree.anyGroupExpanded
    }

    /** Every folder and the three blocks, or all of it back open; never over search results */
    toggleCollapseAll (): void {
        if (this.filtering) {
            return
        }
        const collapse = this.tree.anyGroupExpanded
        this.tree.setAllCollapsed(collapse)
        this.sessions.setSessionsCollapsed(collapse)
        this.recent.setCollapsed(collapse)
        this.sessions.setTunnelsCollapsed(collapse)
    }

    toggleCollapseAllFromMenu (): void {
        this.toggleCollapseAll()
        this.closeContextMenu()
    }

    ////// FAVORITES //////
    isFavorite (profile: PartialProfile<Profile>): boolean {
        return this.workspaces.isFavorite(profile)
    }

    toggleFavorite (profile: PartialProfile<Profile>, event?: Event): void {
        event?.preventDefault()
        event?.stopPropagation()
        if (profile.id) {
            this.workspaces.toggleFavorite(profile)
            this.tree.favoritesChanged()
        }
    }

    toggleFavoriteFromMenu (profile: PartialProfile<Profile>): void {
        this.toggleFavorite(profile)
        this.closeContextMenu()
    }

    isFavoriteGroup (group: PartialProfileGroup<ProfileGroup>): boolean {
        return this.workspaces.isFavoriteGroup(group)
    }

    toggleFavoriteGroupFromMenu (group: PartialProfileGroup<CollapsableProfileGroup>): void {
        this.workspaces.toggleFavoriteGroup(group)
        this.closeContextMenu()
    }

    ////// "ACTIVE" TAB //////
    get narrowedToOpen (): boolean {
        return this.workspaces.narrowedToOpen()
    }

    toggleActiveOnly (): void {
        this.workspaces.toggleActiveOnly()
        this.tree.narrowingChanged()
    }

    ////// PROFILE TUNNEL CONFIGURATION (modal) //////
    /**
     * The plugin's own tunnel editor, and — by the user's explicit choice —
     * the only one. An entry handing over to Tabby's native
     * `showPortForwarding()` modal was built and validated alongside it, then
     * dropped in favour of this one.
     *
     * What that settles, so it is not rediscovered as a bug: nothing here can
     * touch a session that is already running. Everything written goes to the
     * profile's configuration, which Tabby reads only when a session starts.
     * Acting on a live session would mean calling
     * `SSHSession.addPortForward()`, which calls `fw.startLocalListener()` and
     * therefore needs a genuine `ForwardedPort` — a class tabby-ssh does not
     * export at runtime (checked against the installed bundle).
     * Rebuilding one from an existing forward's prototype would only work once
     * the user already had a tunnel, which is circular.
     *
     * The form itself — draft, validation, add/edit/remove — lives in
     * `TunnelsModalComponent` (a centred modal, like the snippets and note
     * editors) rather than in the anchored popup it used to be. What stays
     * here is what the modal cannot know on its own: whether a given forward
     * is one Tabby currently has mounted (`isTunnelLive`, fed by the same
     * poll that drives the tree's own "Active tunnels" section) and whether
     * the profile has a live session at all — both handed to the modal as
     * callbacks bound to `profile` below, rather than as a one-time snapshot,
     * so they stay accurate even if a session opens or closes while the modal
     * is open.
     */
    /** Port forwarding is an SSH-profile notion — the menu entries stay hidden on local/serial/telnet profiles rather than offering a setting Tabby would ignore. */
    get isSshProfileMenu (): boolean {
        return this.contextMenuProfile?.type === 'ssh'
    }

    async openProfileTunnels (): Promise<void> {
        const profile = this.contextMenuProfile
        this.closeContextMenu()
        if (!profile) {
            return
        }
        const modal = this.modals.open(TunnelsModal, {
            profile,
            isLive: (forward: ForwardedPortConfig) => this.sessions.isTunnelLive(forward, profile.id),
            hasLiveSession: () => !!this.sessions.liveTabFor(profile) || this.sessions.hasTunnelSession(profile.id),
        }, { size: 'lg' })
        await modal.result.catch(() => null)
    }

    /** The context menu profile's tunnels-only connection, for "Disconnect" */
    get contextMenuTunnelSession (): boolean {
        return !!this.contextMenuProfile && this.sessions.hasTunnelSession(this.contextMenuProfile.id)
    }

    async disconnectTunnelSession (profileId: string|undefined, event?: MouseEvent): Promise<void> {
        event?.preventDefault()
        event?.stopPropagation()
        this.closeContextMenu()
        if (profileId) {
            await this.sessions.stopTunnelSession(profileId)
        }
    }

    ////// MULTI-SELECTION (profiles only, never groups) //////
    readonly selection = new SelectionModel()
    readonly drag = new DragHoverModel(this.selection, (candidate, ancestor) => isSelfOrDescendant(this.tree.snapshot.peek().raw, candidate, ancestor))

    canMoveSelectionTo (group: PartialProfileGroup<ProfileGroup>): boolean {
        return this.drop.canMoveSelectionTo(group)
    }

    async moveSelectionToGroup (target: PartialProfileGroup<ProfileGroup>): Promise<void> {
        this.closeContextMenu()
        await this.drop.moveSelection(target)
    }

    /**
     * Destination paths are built from the unfiltered flat tree: hidden
     * folders still exist, and a move/copy must never silently omit them.
     */
    private folderPath (group: PartialProfileGroup<ProfileGroup>, all: PartialProfileGroup<ProfileGroup>[]): string {
        const byId = new Map(all.map(item => [item.id, item]))
        const parts: string[] = []
        const seen = new Set<string>()
        let current: PartialProfileGroup<ProfileGroup>|undefined = group
        while (current && !seen.has(current.id)) {
            parts.push(current.name || this.translate.instant('Folder'))
            seen.add(current.id)
            current = current.parentGroupId ? byId.get(current.parentGroupId) : undefined
        }
        return parts.reverse().join(' / ')
    }

    /** Checks ancestry against a single fresh snapshot, not the workspace-filtered display tree. */
    private insideFolder (candidateId: string, sourceId: string, all: PartialProfileGroup<ProfileGroup>[]): boolean {
        const byId = new Map(all.map(item => [item.id, item]))
        const seen = new Set<string>()
        let current = byId.get(candidateId)
        while (current && !seen.has(current.id)) {
            if (current.id === sourceId) {
                return true
            }
            seen.add(current.id)
            current = current.parentGroupId ? byId.get(current.parentGroupId) : undefined
        }
        return false
    }

    /**
     * Context-menu Move/Copy: choose a destination using a native select and
     * explicitly confirm before any write. The dialog also works without
     * precision dragging and is navigable with a keyboard.
     */
    async openFolderTransfer (action: 'move'|'copy'): Promise<void> {
        const selected = this.contextMenuGroup
        this.closeContextMenu()
        if (!selected?.editable) {
            return
        }

        const all = await readProfileGroups(this.profilesService, this.config)
        const source = all.find(group => group.id === selected.id)
        if (!source?.editable) {
            this.notices.error(this.translate.instant('The folder is no longer available.'))
            return
        }

        const candidates: FolderTransferDestination[] = [
            { id: null, value: 'root', label: this.translate.instant('Top level (no folder)') },
            ...all.filter(group =>
                group.editable && !this.insideFolder(group.id, source.id, all),
            ).map(group => ({
                id: group.id,
                value: group.id,
                label: this.folderPath(group, all),
            })).sort((a, b) => a.label.localeCompare(b.label)),
        ].filter(destination => action === 'copy' || destination.id !== (source.parentGroupId ?? null))

        if (!candidates.length) {
            this.notices.notice(this.translate.instant('No other destination is available.'))
            return
        }

        // Opened inside the zone: this runs after an await on a Tabby API, so
        // outside of it the dialog stayed blank until the next mouse move
        //.
        //
        // A move preselects nothing, so a reflex Enter cannot send the folder
        // somewhere. A copy keeps its current parent preselected: the worst a
        // reflex Enter does there is a copy next to the original.
        const preferred = action === 'copy' ? (source.parentGroupId ?? 'root') : ''
        const modal = this.modals.open(FolderTransferModal, {
            action,
            sourceName: source.name ?? '',
            destinations: candidates,
            selectedDestination: candidates.some(destination => destination.value === preferred) ? preferred : '',
        })

        const selectedDestination = await modal.result.catch(() => null) as FolderTransferDestination|null
        if (!selectedDestination) {
            return
        }

        // Re-check when the modal closes: a folder may have been renamed,
        // deleted or reparented while it was open.
        const fresh = await readProfileGroups(this.profilesService, this.config)
        const current = fresh.find(group => group.id === source.id)
        const destinationId = selectedDestination.id
        const destination = destinationId === null ? null : fresh.find(group => group.id === destinationId && group.editable)
        if (!current?.editable || (destinationId !== null && !destination)
            || !candidates.some(candidate => candidate.id === destinationId)
            || this.insideFolder(destinationId ?? '', current?.id ?? '', fresh)
            || (action === 'move' && destinationId === (current.parentGroupId ?? null))) {
            this.notices.error(this.translate.instant('The selected folder or destination is no longer available.'))
            return
        }

        try {
            if (action === 'move') {
                // Same proven recreate / migrate / delete path used by folder
                // drag-and-drop. Directly writing parentGroupId corrupts
                // Tabby's groups and would lose hidden descendants.
                const id = await this.drop.reparentGroup(current.id, {
                    name: current.name, icon: current.icon, color: current.color,
                }, destinationId, fresh)
                this.placeGroupInOrders(id, destinationId)
            } else {
                const name = this.groupCopyName(current.name, destinationId, fresh)
                const groupIds = new Map<string, string>()
                const profileIds = new Map<string, string>()
                const id = await this.cloneGroupTo(current.id, destinationId, name, fresh, groupIds, profileIds)
                this.copyFolderOrders(groupIds, profileIds)
                this.placeGroupInOrders(id, destinationId)
            }
            await this.config.save()
            this.notices.notice(
                action === 'move'
                    ? this.translate.instant('Folder "{name}" moved to "{destination}".', {
                        name: current.name, destination: destination?.name ?? this.translate.instant('Top level (no folder)'),
                    })
                    : this.translate.instant('Folder "{name}" copied to "{destination}".', {
                        name: current.name, destination: destination?.name ?? this.translate.instant('Top level (no folder)'),
                    }),
            )
        } catch (error) {
            // As with the existing drop handler, persist partial writes rather
            // than silently discarding them if a provider fails mid-operation.
            try {
                await this.config.save()
            } catch (saveError) {
                console.error('[sidebarPlus] could not save after folder transfer error', saveError)
            }
            console.error('[sidebarPlus] folder transfer failed', error)
            this.notices.error(
                action === 'move'
                    ? this.translate.instant('Could not move folder "{name}".', { name: current.name })
                    : this.translate.instant('Could not copy folder "{name}".', { name: current.name }),
                this.translate.instant('Some changes may already be saved; check the destination.') + ' ' + String(error),
            )
        }
    }

    /** Choose a unique sibling name even when the destination is hidden in this workspace. */
    private groupCopyName (name: string, parentId: string|null, groups: PartialProfileGroup<ProfileGroup>[]): string {
        const taken = new Set(groups.filter(group => (group.parentGroupId ?? null) === parentId).map(group => group.name))
        const base = this.translate.instant('{name} - Copy', { name })
        let candidate = base
        for (let n = 2; taken.has(candidate); n++) {
            candidate = `${base} ${n}`
        }
        return candidate
    }

    /**
     * Copy the actual local profile data (including options and group
     * defaults) without going through clipboard sharing, which deliberately
     * strips credentials. Every new profile and folder receives its own id.
     */
    private async cloneGroupTo (
        sourceId: string,
        parentId: string|null,
        name: string,
        all: PartialProfileGroup<ProfileGroup>[],
        groupIds: Map<string, string>,
        profileIds: Map<string, string>,
    ): Promise<string> {
        const original = all.find(group => group.id === sourceId)
        if (!original?.editable) {
            throw new Error('Source folder not found or not editable')
        }
        const { id: _oldId, profiles: _profiles, children: _children, ...fields } =
            structuredClone(original) as PartialProfileGroup<ProfileGroup> & { children?: unknown }
        const copy = {
            ...fields, id: '', name, parentGroupId: parentId ?? undefined,
        } as PartialProfileGroup<ProfileGroup>
        await this.profilesService.newProfileGroup(copy, { genId: true })
        if (!copy.id || copy.id === original.id) {
            throw new Error('Copying the folder did not generate a new id')
        }
        groupIds.set(original.id, copy.id)
        this.annotations.copyNote(original.id, copy.id)
        this.snippets.copy(original.id, copy.id)

        for (const profile of original.profiles ?? []) {
            if (profile.isTemplate || (profile as PartialProfile<Profile> & { isBuiltin?: boolean }).isBuiltin) {
                continue
            }
            const duplicated = structuredClone(profile) as PartialProfile<Profile> & { isTemplate?: boolean, isBuiltin?: boolean }
            delete duplicated.isTemplate
            delete duplicated.isBuiltin
            // The original id must never be reused by a copied profile.
            delete duplicated.id
            duplicated.group = copy.id
            await this.profilesService.newProfile(duplicated)
            if (!duplicated.id || duplicated.id === profile.id) {
                throw new Error('Copying a profile did not generate a new id')
            }
            this.annotations.copyNote(profile.id, duplicated.id)
            // Tags follow a copy, as they do a duplicated profile.
            this.annotations.setTags(duplicated.id, this.annotations.tagsFor(profile.id))
            if (profile.id) {
                profileIds.set(profile.id, duplicated.id)
                this.snippets.copy(profile.id, duplicated.id)
            }
        }
        for (const child of all.filter(group => group.parentGroupId === original.id)) {
            await this.cloneGroupTo(child.id, copy.id, child.name, all, groupIds, profileIds)
        }
        return copy.id
    }

    /**
     * Preserve explicit sibling order within a copied subtree, independently
     * for All and for each workspace. IDs inside the copies are new, so
     * copying the old lists directly would point at the originals.
     * Visibility, favorites and other workspace-specific choices are NOT
     * duplicated: the new folders start visible, like newly created folders.
     */
    private copyFolderOrders (groupIds: Map<string, string>, profileIds: Map<string, string>): void {
        this.config.store.sidebarPlus ??= {}
        const copyOrders = (
            source: Record<string, string[]>|undefined,
            childIds: Map<string, string>,
        ): Record<string, string[]> => {
            const copied = { ...(source ?? {}) }
            for (const [oldGroupId, newGroupId] of groupIds) {
                if (source?.[oldGroupId]) {
                    copied[newGroupId] = source[oldGroupId]
                        .map(oldChildId => childIds.get(oldChildId))
                        .filter((id): id is string => !!id)
                }
            }
            return copied
        }

        const settings = this.config.store.sidebarPlus
        settings.groupOrder = copyOrders(settings.groupOrder, groupIds)
        const workspaces: SidebarWorkspace[] = settings.workspaces ?? []
        for (const workspace of workspaces) {
            workspace.groupOrder = copyOrders(workspace.groupOrder, groupIds)
            workspace.profileOrder = copyOrders(workspace.profileOrder, profileIds)
        }
        settings.workspaces = workspaces
    }

    /**
     * Move the new id to the top of its target sibling list across workspaces.
     * Reparenting changes ids; TreeIds.migrateGroup() has already mapped
     * references to the new id, but they still point to the *old* parent.
     * Filtering all order values avoids stale/duplicate placements.
     */
    private placeGroupInOrders (groupId: string, parentId: string|null): void {
        this.config.store.sidebarPlus ??= {}
        const place = (order: Record<string, string[]>|undefined): Record<string, string[]> => {
            const updated: Record<string, string[]> = {}
            for (const [key, ids] of Object.entries(order ?? {})) {
                updated[key] = ids.filter(id => id !== groupId)
            }
            const key = parentId ?? 'root'
            updated[key] = [groupId, ...(updated[key] ?? [])]
            return updated
        }
        const settings = this.config.store.sidebarPlus
        settings.groupOrder = place(settings.groupOrder)
        const workspaces: SidebarWorkspace[] = settings.workspaces ?? []
        for (const workspace of workspaces) {
            workspace.groupOrder = place(workspace.groupOrder)
        }
        settings.workspaces = workspaces
    }

    ////// GROUP DELETION (context menu) //////
    onGroupContextMenu (event: MouseEvent, group: PartialProfileGroup<CollapsableProfileGroup>): void {
        event.preventDefault()
        event.stopPropagation()
        // 'ungrouped' is not editable (it is Tabby's synthetic bucket, it has
        // no name/icon/children to act on) but it *is* a legal move target —
        // onProfileDrop() accepts it, so a drag can put profiles there while
        // the menu could not. Opened for that one purpose when a selection is
        // waiting, with a reduced menu offering only the move.
        if (!group.editable && !this.canMoveSelectionTo(group)) {
            return
        }
        this.contextMenuProfile = null
        this.contextMenuGroup = group
        this.contextMenuRoot = false
        this.contextMenuMode = 'menu'
        this.contextMenuX = event.clientX
        this.contextMenuY = event.clientY
    }

    /** Right-click on empty sidebar space (not on any group/profile row) — offers root-level creation. */
    onSidebarContextMenu (event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        this.contextMenuGroup = null
        this.contextMenuProfile = null
        this.contextMenuRoot = true
        this.contextMenuMode = 'menu'
        this.contextMenuX = event.clientX
        this.contextMenuY = event.clientY
    }

    /** The menus, form popups and confirmations whose clicks must not close them */
    static readonly POPUP_SELECTOR = '.tabby-context-menu, .tabby-dropdown-menu, .sidebar-plus-popup, .tabby-alert-dialog, .tabby-alert-dialog-backdrop'

    closeContextMenu (): void {
        this.contextMenuGroup = null
        this.contextMenuProfile = null
        this.contextMenuRoot = false
        this.contextMenuWorkspace = null
        this.contextMenuMode = 'menu'
    }

    // Checks the click's target rather than relying on descendant
    // (click)='$event.stopPropagation()' bindings to suppress this — those
    // bindings don't reliably stop this HostListener('document:click') from
    // firing regardless (observed via console.trace: it runs synchronously
    // right after a menu item's own click handler, even for items whose
    // ancestor .group-context-menu has a stopPropagation click binding).
    onDocumentClick (event: MouseEvent): void {
        const target = event.target as HTMLElement
        if (target.closest(SidebarPlusTreeComponent.POPUP_SELECTOR)) {
            return
        }
        this.closeContextMenu()
        // Clicking anywhere that is not a profile row drops the selection
        // (empty space, a folder row, the workspace bar) — the OS-standard
        // "click away to deselect". Profile rows are excluded because
        // onProfileClick() owns that case and needs to read the modifier keys;
        // letting this run there would clear the selection on the very click
        // meant to extend it. Tested by attribute rather than by trusting a
        // descendant's stopPropagation(), which does not suppress this
        // HostListener at all.
        // .selection-bar is excluded too: it is the readout of the selection,
        // so clicking it must not be what destroys it. Its own ✕ clears
        // explicitly.
        if (!target.closest('[data-profile-row], .selection-bar')) {
            this.selection.clear()
        }
    }

    ////// RENAME (context menu, inline — no modal) //////
    openRenamePrompt (): void {
        this.renameValue = this.contextMenuProfile?.name ?? this.contextMenuGroup?.name ?? ''
        this.contextMenuMode = 'rename'
    }

    async confirmRename (): Promise<void> {
        const name = this.renameValue.trim()
        if (!name) {
            return
        }
        if (this.contextMenuProfile) {
            this.contextMenuProfile.name = name
            await this.profilesService.writeProfile(this.contextMenuProfile)
        } else if (this.contextMenuGroup) {
            // Minimal {id, name} object only — see IconPickerModalComponent's
            // applyIcon() for why (never pass contextMenuGroup itself, it
            // carries plugin-computed fields that writeProfileGroup() would
            // Object.assign() straight into config.yaml).
            await this.profilesService.writeProfileGroup({ id: this.contextMenuGroup.id, name } as PartialProfileGroup<ProfileGroup>)
        } else {
            return
        }
        await this.config.save()
        this.closeContextMenu()
    }

    ////// GROUP / PROFILE CREATION (context menu) //////
    openCreateGroupPrompt (): void {
        this.contextMenuMode = 'createGroup'
        this.newGroupName = ''
    }

    async createGroup (): Promise<void> {
        const name = this.newGroupName.trim()
        if (!name) {
            return
        }
        const parentGroupId = this.contextMenuGroup?.id
        await this.profilesService.newProfileGroup({ name, parentGroupId } as PartialProfileGroup<ProfileGroup>, { genId: true })
        await this.config.save()
        this.closeContextMenu()
    }

    async openCreateProfilePicker (): Promise<void> {
        this.contextMenuMode = 'createProfile'
        this.builtinTemplatesExpanded = false
        const perProvider = await Promise.all(this.profileProviders.map(async provider => ({
            provider,
            builtins: await provider.getBuiltinProfiles(),
        })))
        this.profileTemplates = perProvider.flatMap(({ provider, builtins }) =>
            builtins.filter(p => p.isTemplate).map(template => ({ provider, template })))
        this.builtinProfileTemplates = perProvider.flatMap(({ provider, builtins }) =>
            builtins.filter(p => isBuiltinFolderProfile(p)).map(template => ({ provider, template })))
    }

    async pickProfileTemplate (entry: { provider: ProfileProvider<Profile>, template: PartialProfile<Profile> }): Promise<void> {
        const groupId = this.contextMenuGroup?.id
        const base = structuredClone(entry.template) as PartialProfile<Profile> & { isTemplate?: boolean, isBuiltin?: boolean, weight?: number }
        delete base.isTemplate
        delete base.isBuiltin
        delete base.weight
        // A built-in's fixed id would otherwise survive into the copy
        delete base.id
        base.group = groupId
        this.closeContextMenu()

        const modal = openProfileModal(this.modals, base, entry.provider)
        if (!modal) {
            this.notifications.error(this.translate.instant(PROFILE_MODAL_UNAVAILABLE))
            return
        }

        const result = await modal.result.catch(() => null) as PartialProfile<Profile>|null
        if (!result) {
            return
        }
        result.type = entry.provider.id
        if (!result.name) {
            const cfgProxy = this.profilesService.getConfigProxyForProfile(result)
            result.name = entry.provider.getSuggestedName(cfgProxy) ?? entry.provider.name
        }
        await this.profilesService.newProfile(result)
        await this.config.save()
    }

    ////// PROFILE EDITING (context menu) //////
    onProfileContextMenu (event: MouseEvent, profile: PartialProfile<Profile>): void {
        event.preventDefault()
        event.stopPropagation()
        // OS-standard, and spelled out in the roadmap: right-clicking *outside*
        // the current selection drops it and opens the plain single-profile
        // menu. Right-clicking inside it leaves the selection alone.
        if (!this.selection.isSelected(profile)) {
            this.selection.clear()
        }
        this.contextMenuGroup = null
        this.contextMenuProfile = profile
        this.contextMenuRoot = false
        this.contextMenuMode = 'menu'
        this.contextMenuX = event.clientX
        this.contextMenuY = event.clientY
    }

    ////// ICON PICKER (modal) //////
    /**
     * Opens the icon picker on whichever of the three targets the current
     * menu carries — a profile, a folder, or (from the workspace menu) a
     * workspace, always exactly one. Everything the picker shows and writes
     * — search, favorites, recents, the custom-SVG import, the per-tile
     * favorite toggle — now lives in `IconPickerModalComponent`, a centred
     * modal like the snippets and note editors, rather than in the anchored
     * popup it used to be.
     */
    async openIconPicker (): Promise<void> {
        const profile = this.contextMenuProfile
        const group = this.contextMenuGroup
        const workspace = this.contextMenuWorkspace
        this.closeContextMenu()
        if (!profile && !group && !workspace) {
            return
        }
        const modal = this.modals.open(IconPickerModal, { profile, group, workspace }, { size: 'lg' })
        await modal.result.catch(() => null)
    }

    ////// WORKSPACE COLOR (context menu) //////
    get workspaceColors (): { name: string, value: string }[] {
        return this.workspaces.colors()
    }

    openWorkspaceColorPicker (): void {
        this.contextMenuMode = 'workspaceColor'
    }

    async applyWorkspaceColor (color: string|null): Promise<void> {
        if (!this.contextMenuWorkspace) {
            return
        }
        await this.workspaces.setColor(this.contextMenuWorkspace.id, color)
        this.closeContextMenu()
    }

    clearWorkspaceColor (): Promise<void> {
        return this.applyWorkspaceColor(null)
    }

    /**
     * Opens Tabby's own profile edit modal, exactly the way `tabby-settings`
     * opens it for its own list and `tabby-core` for the native tree: hand it a
     * clone and the profile's provider, then `writeProfile()` the result.
     *
     * This used to drive tabby-settings' DOM instead — open Settings >
     * Profiles, click every collapsed group open, find the row whose `span`
     * carries the profile name, click it, then poll for `.modal-content` to
     * learn when to close the tab again. That was the single most fragile
     * point of the plugin, and it was never necessary: the comment justifying
     * it claimed no public API existed, while `pickProfileTemplate()` opened
     * the very same modal a few hundred lines above. `EditProfileModalComponent`
     * is `@hidden`, which proves nothing about what is exported at runtime
     *, and `src/tabby-settings-augment.d.ts` already declared it.
     *
     * That left two callers naming the modal's inputs by hand, which is what
     * `openProfileModal()` (`src/profileModal.ts`) now holds — one place to
     * assign them, one place to check they still exist.
     *
     * Opening a Settings tab was the *vehicle*, never the intent. It survives
     * only as the fallback below, for a profile whose provider cannot be
     * resolved — where Tabby itself throws.
     */
    async editProfile (profile?: PartialProfile<Profile>): Promise<void> {
        this.closeContextMenu()
        if (!profile) {
            return
        }

        const provider = this.profilesService.providerForProfile(profile)
        if (!provider) {
            // tabby-settings throws here. Sending the user somewhere they can
            // finish the job by hand beats a stack trace they never see.
            this.notifications.error(this.translate.instant('No provider handles "{name}": opening the settings', { name: profile.name }))
            this.openProfilesSettingsTab()
            return
        }

        // Never the live object: the modal mutates what it is handed, so a
        // cancelled edit would otherwise keep its changes — in the displayed
        // tree, and in `config.store` for anything reachable from it. tabby-settings and tabby-core's own tree both clone here too,
        // for the same reason.
        const modal = openProfileModal(this.modals, structuredClone(profile), provider)
        if (!modal) {
            this.notifications.error(this.translate.instant(PROFILE_MODAL_UNAVAILABLE))
            return
        }

        const result = await modal.result.catch(() => null) as PartialProfile<Profile>|null
        if (!result) {
            return
        }
        result.type = provider.id
        await this.profilesService.writeProfile(result)
        await this.config.save()
    }

    ////// PROFILE DUPLICATION (context menu) //////
    /**
     * "Duplicate" — a copy of the profile, in the same folder, named
     * "<name> - Copie".
     *
     * `structuredClone()` first, always: `newProfile()` pushes the very object
     * it is handed into `config.store.profiles`, so a shallow copy would leave
     * both entries sharing one `options` object — editing either would silently
     * edit the other. `contextMenuProfile` happens to be detached already
     * (`readProfileGroups()` clones the whole tree), and relying on that is
     * exactly the kind of assumption that once corrupted a config.
     *
     * `isBuiltin`/`isTemplate` are dropped like `pickProfileTemplate()` does: a
     * copy of a provider-contributed profile belongs to the user, and keeping
     * the flag would file it back under the synthetic "built-in" group, which
     * is not editable. Their `group` is a provider-declared *name*, not a real
     * group id, so it goes too — the copy lands in "Ungrouped", where the user
     * can pick it up.
     *
     * `weight` is kept on purpose: same rank as the original, and `sort()`
     * being stable, the copy lands right underneath it rather than at the end
     * of the folder. `id` is left alone — `newProfile()` overwrites it with a
     * fresh uuid derived from the new name.
     */
    async duplicateProfile (profile: PartialProfile<Profile>): Promise<void> {
        this.closeContextMenu()
        const copy = structuredClone(profile) as PartialProfile<Profile> & { isTemplate?: boolean, isBuiltin?: boolean }
        if (copy.isBuiltin) {
            delete copy.group
        }
        delete copy.isTemplate
        delete copy.isBuiltin
        copy.name = this.copyNameFor(profile)
        await this.profilesService.newProfile(copy)
        // The memo travels with the copy. Nothing carries it on its own — a
        // note is keyed by profile id, and `newProfile()` has just minted a new
        // one — yet duplicating a server to make a variant of it and losing
        // what one had written about it is the wrong default.
        this.annotations.copyNote(profile.id, copy.id)
        // Tags too, for the same reason, and whether or not they are shown,
        // so the copy has them the day they are switched on.
        if (copy.id) {
            this.annotations.setTags(copy.id, this.annotations.tagsFor(profile.id))
        }
        await this.config.save()
    }

    /**
     * "X" → "X - Copie", then "X - Copie 2", "X - Copie 3"… against the names
     * already in the same folder.
     *
     * The bare suffix is what the roadmap asked for, and it is enough right up
     * until the gesture is repeated: duplicating the same profile twice would
     * otherwise put two identically named rows in the tree, with nothing on
     * screen telling them apart.
     *
     * Duplicating a *copy* is a different case and keeps stacking —
     * "X - Copie - Copie" — because that name is genuinely free. Worth knowing
     * before reading it as a bug: it looked like one during the test of
     * 2026-08-03, until the gesture was retraced.
     *
     * Read off `rawGroupsSnapshot` rather than `config.store.profiles`: the
     * latter does not hold provider-contributed profiles, and this only has to
     * be right about what the folder *displays*.
     */
    private copyNameFor (profile: PartialProfile<Profile>): string {
        const siblings = new Set(
            (this.tree.snapshot.peek().raw.find(g => g.id === (profile.group ?? 'ungrouped'))?.profiles ?? [])
                .map(p => p.name),
        )
        const base = this.translate.instant('{name} - Copy', { name: profile.name ?? '' })
        if (!siblings.has(base)) {
            return base
        }
        let n = 2
        while (siblings.has(`${base} ${n}`)) {
            n++
        }
        return `${base} ${n}`
    }

    ////// NOTES AND TAGS //////

    async openNoteModal (): Promise<void> {
        const id = this.contextMenuProfile?.id ?? this.contextMenuGroup?.id
        const name = this.contextMenuProfile?.name ?? this.contextMenuGroup?.name ?? ''
        this.closeContextMenu()
        if (!id) {
            return
        }
        const modal = this.modals.open(NoteModal, { targetName: name, text: this.annotations.noteFor(id) }, { size: 'lg' })
        const text = await modal.result.catch(() => null) as string|null
        if (text === null) {
            return
        }
        this.annotations.setNote(id, text)
        await this.config.save()
    }


    async openTagsModal (): Promise<void> {
        const profile = this.contextMenuProfile
        this.closeContextMenu()
        if (!profile?.id) {
            return
        }
        const modal = this.modals.open(TagsModal, { targetName: profile.name ?? '', text: this.annotations.tagsFor(profile.id).join(', ') })
        const text = await modal.result.catch(() => null) as string|null
        if (text === null) {
            return
        }
        this.annotations.setTags(profile.id, parseTagsInput(text))
        // config.changed$ then rebuilds the pills and the view, search included.
        await this.config.save()
    }

    ////// GROUP SHARING (context menu) //////
    /**
     * "Copy the structure (JSON)" and "Copy without credentials".
     *
     * Two entries rather than one setting: the level belongs to the gesture,
     * not to a preference — the same folder goes to one's other machine whole
     * and to a colleague stripped, and there is no reason to walk to the
     * settings between the two.
     *
     * Reads `rawGroupsSnapshot`, the workspace-*unfiltered* tree, for the same
     * reason `reparentGroup()` does: a folder half-hidden in the active
     * workspace would otherwise export as half a folder, silently.
     */
    async copyGroupStructure (level: PurgeLevel): Promise<void> {
        const group = this.contextMenuGroup
        this.closeContextMenu()
        if (!group) {
            return
        }
        // Tags and notes leave only while they are shown, because what the
        // user cannot see in the sidebar should not end up in a colleague's.
        const payload = buildPayload(group, this.tree.snapshot.peek().raw, level,
            this.settings.showTags ? this.config.store.sidebarPlus?.profileTags ?? {} : {},
            this.settings.showNotes ? this.config.store.sidebarPlus?.profileNotes ?? {} : {})
        this.platform.setClipboard({ text: JSON.stringify(payload, null, 2) })

        const { folders, profiles } = countPayload(payload.group)
        const purged = this.describePurgeText(payload.removed)
        this.notices.notice(
            this.translate.instant(
                'Folder "{name}" copied: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.',
                { name: group.name ?? '', folders, profiles },
            ),
            purged ? this.translate.instant('Removed: {purged}.', { purged }) : undefined,
        )
    }

    /**
     * "Paste the folder", from the right-click on empty sidebar space.
     *
     * At the root only, which is where the roadmap put it. Pasting *into* a
     * folder is the same code with a different parent, but the folder menu
     * already carries eleven entries and nobody has asked.
     *
     * Nothing here trusts the payload: `parsePayload()` re-runs the purge on
     * the way in, because the JSON is text off the clipboard — hand-editable,
     * possibly written elsewhere — and its own account of what it had removed
     * is worth nothing.
     */
    async pasteGroup (): Promise<void> {
        this.closeContextMenu()
        const { payload, error } = parsePayload(await this.platform.readClipboard())
        if (!payload) {
            this.notices.error(error ? this.tMsg(error) : this.translate.instant('The clipboard does not hold a shared folder.'))
            return
        }

        const name = payload.group.name?.trim() || this.translate.instant('Pasted folder')
        const { folders, profiles } = countPayload(payload.group)
        const purged = this.describePurgeText(payload.removed)

        // Against the root folders as *displayed*, from the unfiltered
        // snapshot: a folder hidden in the active workspace still occupies its
        // name, and colliding with something invisible is worse than colliding
        // with something one can see.
        const collision = this.tree.snapshot.peek().raw.find(g => !g.parentGroupId && g.name === name)
        let target: string|null = null
        let finalName = name

        if (collision) {
            const modal = this.modals.open(PasteGroupModal, {
                groupName: name,
                folders,
                profiles,
                suffixedName: this.rootGroupCopyName(name),
                purged,
            })
            const resolution = await modal.result.catch(() => null) as PasteResolution|null
            if (!resolution) {
                return
            }
            if (resolution === 'merge') {
                target = collision.id
            } else {
                finalName = this.rootGroupCopyName(name)
            }
        }

        const created = await this.applySharedGroup(payload.group, finalName, target, undefined)
        await this.config.save()

        // A profile whose provider is not installed is not an error — it is
        // stored fine and does nothing when launched. Said once, here, because
        // the row looks exactly like any other and the failure would only show
        // on a double-click much later.
        const unknown = created.types.filter(t => !this.profileProviders.some(p => p.id === t))
        this.notices.notice(
            this.translate.instant(
                'Folder "{name}" pasted: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.',
                { name: finalName, folders: created.folders, profiles: created.profiles },
            ),
            [
                purged ? this.translate.instant('Removed at export: {purged}. To be re-entered.', { purged }) : '',
                unknown.length ? this.translate.instant(
                    '{count, plural, one {Profile type not installed} other {Profile types not installed}}: {list}.',
                    { count: unknown.length, list: [...new Set(unknown)].join(', ') },
                ) : '',
            ].filter(Boolean).join(' ') || undefined,
        )

        // Said separately, and as an error: a payload that still carried what
        // its own header called removed was not written by this plugin, or was
        // edited afterwards. The paste itself is fine — the second purge caught
        // it — but the user is entitled to know the JSON they pasted was not
        // what it claimed.
        if (!isEmptyReport(payload.strippedOnImport)) {
            this.notices.error(
                this.translate.instant('This JSON still carried secrets its own header declared removed.'),
                this.translate.instant('Removed at paste: {purged}.', { purged: this.describePurgeText(payload.strippedOnImport!) }),
            )
        }
    }

    /**
     * Writes one shared folder and everything under it into the config.
     *
     * `target` is set only when merging: the folder already exists, so nothing
     * is created for this level and the contents land inside it. A sub-folder
     * colliding *inside* a merge is not asked about again — it is created
     * alongside, which the modal says out loud.
     *
     * `newProfileGroup({ genId: true })` mints the id and writes it back onto
     * the object handed over, exactly as `reparentGroup()` relies on.
     */
    private async applySharedGroup (
        shared: SharedGroup,
        name: string,
        target: string|null,
        parentGroupId: string|undefined,
    ): Promise<{ folders: number, profiles: number, types: string[] }> {
        let groupId = target
        let folders = 0
        if (!groupId) {
            const group = {
                id: '',
                name,
                icon: shared.icon,
                color: shared.color,
                defaults: shared.defaults,
                parentGroupId,
            } as PartialProfileGroup<ProfileGroup>
            await this.profilesService.newProfileGroup(group, { genId: true })
            groupId = group.id
            folders = 1
        }

        let profiles = 0
        const types: string[] = []
        for (const shape of shared.profiles) {
            // Rebuilt rather than spread from the payload: what goes into
            // `config.store.profiles` is the plugin's own object, never one
            // parsed off the clipboard. `newProfile()` mints the id.
            const profile = {
                name: shape.name || this.translate.instant('Profile'),
                type: shape.type,
                icon: shape.icon,
                color: shape.color,
                weight: shape.weight,
                options: shape.options ?? {},
                group: groupId,
            } as PartialProfile<Profile>
            await this.profilesService.newProfile(profile)
            // Filed under the id newProfile() has just minted. Stored even
            // with tags switched off, like any tag, and simply not shown.
            if (shape.tags?.length && profile.id) {
                this.annotations.setTags(profile.id, shape.tags)
            }
            if (shape.note && profile.id) {
                this.annotations.setNote(profile.id, shape.note)
            }
            profiles++
            if (shape.type) {
                types.push(shape.type)
            }
        }

        for (const child of shared.children) {
            const sub = await this.applySharedGroup(child, child.name?.trim() || this.translate.instant('Folder'), null, groupId)
            folders += sub.folders
            profiles += sub.profiles
            types.push(...sub.types)
        }

        return { folders, profiles, types }
    }

    /**
     * "Prod" → "Prod - Copie", then "Prod - Copie 2", among the root folders.
     *
     * Same shape as `copyNameFor()` for profiles, deliberately: two gestures
     * that produce a near-duplicate should name it the same way, and the user
     * has already read that suffix once.
     */
    private rootGroupCopyName (name: string): string {
        const taken = new Set(this.tree.snapshot.peek().raw.filter(g => !g.parentGroupId).map(g => g.name))
        const base = this.translate.instant('{name} - Copy', { name })
        if (!taken.has(base)) {
            return base
        }
        let n = 2
        while (taken.has(`${base} ${n}`)) {
            n++
        }
        return `${base} ${n}`
    }

    ////// SNIPPETS //////
    /** How long a snippet waits for a session it asked to be launched, and how often it looks. */
    private static readonly SNIPPET_LAUNCH_POLL_MS = 250
    private static readonly SNIPPET_LAUNCH_ATTEMPTS = 80

    /**
     * Opens the snippets modal on the right-clicked profile or folder.
     *
     * Everything it shows and writes lives in `SidebarPlusSnippetsService`.
     * What stays here is what needs the sidebar's own reach: running a snippet
     * into a session, and opening the settings tab.
     */
    async openSnippetsModal (): Promise<void> {
        const profile = this.contextMenuProfile
        const group = this.contextMenuGroup
        this.closeContextMenu()
        const modal = this.modals.open(SnippetsModal, { profile, group }, { size: 'lg' })
        const result = await modal.result.catch(() => null) as SnippetsModalResult|null
        if (!result) {
            return
        }
        if (result.action === 'library') {
            settingsTabRequest.section = 'snippets'
            this.openSettingsTab(SIDEBAR_SETTINGS_TAB_ID)
            return
        }
        await this.runSnippet(result.snippet, profile)
    }


    /**
     * Writes a snippet into the profile's session.
     *
     * Both behaviours are resolved from the chain, so the answer may come from
     * the profile, from its folder, or from one further up.
     */
    private async runSnippet (snippet: SidebarSnippet, profile: PartialProfile<Profile>|null): Promise<void> {
        if (!profile) {
            return
        }
        const chain = this.snippets.chainForProfile(profile)
        // The snippet is passed along: its own answer overrides the profile and
        // its folders, so a destructive command cannot be made self-running by
        // a permissive folder.
        const execute = this.snippets.resolveSetting('execute', chain, snippet.id)
        const autoLaunch = this.snippets.resolveSetting('autoLaunch', chain, snippet.id)
        const { text, missing } = this.snippets.expand(snippet, chain, profile)
        if (missing.length) {
            this.notices.error(
                this.translate.instant('"{name}" expects a value', { name: snippet.name }),
                this.translate.instant('{list}: to fill in under "Snippets".', { list: missing.map(name => `{{${name}}}`).join(', ') }),
            )
            return
        }

        let tab = this.terminalTabForProfile(profile)
        if (!tab) {
            if (!autoLaunch) {
                this.notices.notice(this.translate.instant('"{name}" has no open session', { name: profile.name }))
                return
            }
            await this.launchProfile(profile)
            tab = await this.waitForTerminalTab(profile)
            if (!tab) {
                this.notices.error(this.translate.instant('The session of "{name}" did not open', { name: profile.name }))
                return
            }
            // Only on a session this click just opened: an already-open one has
            // nothing left to settle. See `launchDelayMs` for why a plain wait
            // is the honest answer here rather than a cleverer one.
            const delay = this.snippets.resolveDelay(chain, snippet.id)
            if (delay) {
                await new Promise(resolve => setTimeout(resolve, delay))
            }
        }
        // Brought to the front before anything is written: in the default
        // "type it, don't run it" mode the command sits at the prompt waiting
        // for the user's Enter, and a prompt they cannot see is worse than no
        // snippet at all.
        focusTab(this.app, tab)
        tab.sendInput(execute ? `${text}\n` : text)
    }

    /**
     * Any terminal tab currently backed by this profile — SSH or not.
     *
     * Deliberately wider than `ActiveSessionsModel.liveTabFor()`, which answers the
     * same question for tunnels and has to stay SSH-only. What a snippet needs
     * is something that can be typed into, i.e. a `BaseTerminalTabComponent`,
     * so a local profile gets snippets too.
     *
     * `instanceof` is safe on this class where it is not on `SSHTabComponent`:
     * Tabby's plugin loader caches `tabby-terminal`, so only one copy of it is
     * ever loaded (is about `tabby-ssh`, which it does not cache).
     * `hotkeys.ts` already leans on the same test.
     */
    private terminalTabForProfile (profile: PartialProfile<Profile>): BaseTerminalTabComponent<any>|null {
        if (!profile.id) {
            return null
        }
        for (const tab of getAllOpenTabs(this.app)) {
            if (!(tab instanceof BaseTerminalTabComponent)) {
                continue
            }
            const backing = tab as unknown as ProfileBackedTab
            // A non-null `session` is the honest "still live" test — see
            // isLiveSSHTab() for why the transport's own flag is not.
            if (backing.profile?.id === profile.id && backing.session) {
                return tab
            }
        }
        return null
    }

    /**
     * Polls for the session a launch is bringing up.
     *
     * There is no "the remote shell is ready" signal to await: `launchProfile()`
     * resolves once the tab exists, and the transport comes up some time later.
     * So the tab is polled for, and what the snippet then hits is whatever the
     * prompt is at that moment — on a server with a long MOTD the text can land
     * mid-banner. Survivable because the default is to *type* the command
     * rather than run it. The optional wait is for the servers where it is not
     * enough.
     */
    private async waitForTerminalTab (profile: PartialProfile<Profile>): Promise<BaseTerminalTabComponent<any>|null> {
        for (let attempt = 0; attempt < SidebarPlusTreeComponent.SNIPPET_LAUNCH_ATTEMPTS; attempt++) {
            await new Promise(resolve => setTimeout(resolve, SidebarPlusTreeComponent.SNIPPET_LAUNCH_POLL_MS))
            const tab = this.terminalTabForProfile(profile)
            if (tab) {
                return tab
            }
        }
        return null
    }

    /** Settings > Profiles. Only reached when a profile has no resolvable provider. */
    private openProfilesSettingsTab (): void {
        this.openSettingsTab('profiles')
    }

    /** Reuses a Settings tab the user already had open rather than stacking a second one. */
    private openSettingsTab (activeTab: string): void {
        if (!this.settingsTab) {
            return
        }
        const existing = this.app.tabs.find(t => t instanceof this.settingsTab) as any
        if (existing) {
            existing.activeTab = activeTab
            this.app.selectTab(existing)
            return
        }
        this.app.openNewTabRaw({ type: this.settingsTab, inputs: { activeTab } })
    }

    /**
     * Refuses to delete a folder that still holds anything — counted on the
     * *unfiltered* snapshot, not on the node as displayed.
     *
     * The displayed node has already been through the active workspace's
     * hide lists, so a folder whose whole content is hidden there looked empty
     * and sailed past this guard. `deleteProfileGroup()` then removed the group
     * and cleared `group` on every profile that lived in it: the hidden
     * profiles resurfaced in "Ungrouped", visible everywhere, and hidden
     * subfolders were orphaned up to the root. `rawGroupsSnapshot` is the same
     * source `isSelfOrDescendant()` and `rescueTargetGroupId()` already consult
     * for exactly this kind of check.
     */
    async deleteGroup (group: PartialProfileGroup<CollapsableProfileGroup>): Promise<void> {
        const childCount = this.tree.snapshot.peek().raw.filter(g => g.parentGroupId === group.id).length
        const profileCount = this.tree.snapshot.peek().raw.find(g => g.id === group.id)?.profiles?.length ?? 0
        if (childCount || profileCount) {
            const reasons: string[] = []
            if (childCount) {
                reasons.push(this.translate.instant('{count, plural, one {# subfolder} other {# subfolders}}', { count: childCount }))
            }
            if (profileCount) {
                reasons.push(this.translate.instant('{count, plural, one {# profile} other {# profiles}}', { count: profileCount }))
            }
            // Said explicitly when the folder looks empty on screen: otherwise
            // the refusal reads as a bug rather than as a warning.
            const visible = (group.children?.length ?? 0) + (group.profiles?.length ?? 0)
            const hint = visible === 0
                ? ' ' + this.translate.instant('This content is hidden in the workspace "{name}".', { name: this.activeWorkspace?.name ?? this.translate.instant('current') })
                : ''
            this.notifications.error(
                this.translate.instant('Cannot delete "{name}"', { name: group.name }),
                this.translate.instant('This folder still contains {reasons}.{hint} Empty it first.', {
                    reasons: reasons.length === 2 ? this.translate.instant('{a} and {b}', { a: reasons[0], b: reasons[1] }) : reasons[0],
                    hint,
                }),
            )
            this.closeContextMenu()
            return
        }
        await this.profilesService.deleteProfileGroup(group)
        this.ids.forget('group', group.id)
        this.config.save()
        this.closeContextMenu()
    }

    ////// PROFILE DELETION (context menu) //////
    confirmDeleteProfile (): void {
        this.contextMenuMode = 'confirmDeleteProfile'
    }

    async deleteProfile (profile: PartialProfile<Profile>): Promise<void> {
        await this.profilesService.deleteProfile(profile)
        if (profile.id) {
            this.ids.forget('profile', profile.id)
        }
        await this.config.save()
        this.closeContextMenu()
    }
}
