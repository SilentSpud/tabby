import { Subscription } from 'rxjs'
import { Injectable, Injector, PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import { COLLAPSE_SIDEBAR_HOTKEY, FOCUS_FILTER_HOTKEY, TOGGLE_SIDEBAR_HOTKEY } from '../hotkeys'
import { ActiveSessionsModel } from './tree/activeSessions'
import { Annotations } from './tree/annotations'
import { TreeContext, TreeServices } from './tree/context'
import { ContextMenuModel, POPUP_SELECTOR } from './tree/contextMenu'
import { DragHoverModel } from './tree/dragState'
import { Launcher } from './tree/launcher'
import { SidebarLayout } from './tree/layout'
import { openProfileTunnels } from './tree/menuActions'
import { RecentProfilesModel } from './tree/recentProfiles'
import { SelectionModel } from './tree/selection'
import { SidebarSettings } from './tree/settings'
import { TreeDrop } from './tree/treeDrop'
import { isSelfOrDescendant, TreeIds } from './tree/treeIds'
import { TreeModel } from './tree/treeModel'
import type { TreeGroup } from './tree/types'
import { WorkspacesModel } from './tree/workspaces'

/**
 * The sidebar's composition root: it builds the models, wires them to
 * Tabby's streams, and keeps the few gestures that span several of them.
 * The view reads the models' fields and runs the actions in `tree/`.
 */
@Injectable()
export class SidebarPlusTreeComponent implements TreeContext {
    readonly services: TreeServices
    readonly settings: SidebarSettings
    readonly annotations: Annotations
    readonly ids: TreeIds
    readonly layout: SidebarLayout
    readonly recent: RecentProfilesModel
    /** What is open: connection dots, active sessions and tunnels */
    readonly sessions: ActiveSessionsModel
    readonly workspaces: WorkspacesModel
    readonly launcher: Launcher
    readonly tree: TreeModel
    readonly selection = new SelectionModel()
    readonly drag: DragHoverModel
    readonly drop: TreeDrop
    readonly menu = new ContextMenuModel()

    private subscriptions: Subscription[] = []

    constructor (injector: Injector) {
        const s = this.services = injector.instantiate(TreeServices)
        this.settings = new SidebarSettings(s.config, s.hostApp, s.hostWindow)
        this.annotations = new Annotations(s.config, this.settings)
        this.ids = new TreeIds(s.config, s.snippets, this.annotations, () => this.tree.snapshot.peek().raw)
        this.layout = new SidebarLayout(s.visibility)
        this.recent = new RecentProfilesModel(() => this.settings.showRecentProfiles)
        this.sessions = new ActiveSessionsModel(s.app, s.platform, s.injector, s.ping, s.visibility, s.notices, s.translate, this.settings, {
            openTunnels: profile => void openProfileTunnels(this, profile),
            openProfilesChanged: () => {
                if (this.workspaces.narrowedToOpen()) {
                    this.tree.narrowingChanged()
                }
            },
        })
        this.workspaces = new WorkspacesModel(s.config, s.platform, s.notices, s.translate, this.settings, () => this.tree.snapshot())
        this.launcher = new Launcher(s.app, s.profiles, s.tabs, s.notifications, s.notices, s.translate, s.snippets, this.settings, this.recent,
            () => this.workspaces.active())
        this.tree = new TreeModel(s.config, s.profiles, s.translate, s.snippets, this.settings, this.annotations, this.workspaces,
            id => this.sessions.isOpen(id), (profile, split, event) => split ? this.launcher.launchInSplit(profile) : this.openProfile(profile, event))
        this.drag = new DragHoverModel(this.selection, (candidate, ancestor) => isSelfOrDescendant(this.tree.snapshot.peek().raw, candidate, ancestor))
        this.drop = new TreeDrop(s.config, s.profiles, s.notifications, s.translate, this.ids, this.selection, this.drag, this.tree, this.workspaces)
    }

    async ngOnInit (): Promise<void> {
        const s = this.services
        this.annotations.refreshTagPills()
        await this.tree.start()
        this.subscriptions.push(
            // Dropped on destroy: the sidebar is unmounted when switched off
            s.config.changed$.subscribe(() => {
                // First: switching a block off can change what the build reads
                this.reconcileHiddenBlocks()
                // Before the rebuild, so the rows come back with their pills
                this.annotations.refreshTagPills()
                void this.tree.configChanged()
            }),
            // hotkey$ stays quiet while a text field has the focus, the filter included
            s.hotkeys.hotkey$.subscribe(id => {
                if (id === FOCUS_FILTER_HOTKEY) {
                    this.focusFilter()
                } else if (id === TOGGLE_SIDEBAR_HOTKEY) {
                    s.visibility.toggle()
                } else if (id === COLLAPSE_SIDEBAR_HOTKEY) {
                    s.visibility.toggleCollapsed()
                }
            }),
            s.profiles.quickConnected$.subscribe(profile => this.recent.recordQuickConnect(profile)),
        )
        this.sessions.start()
    }

    ngOnDestroy (): void {
        this.layout.dispose()
        this.sessions.dispose()
        for (const subscription of this.subscriptions) {
            subscription.unsubscribe()
        }
        this.subscriptions = []
        this.selection.dispose()
    }

    /** What the view renders, see TreeModel */
    get rootGroups (): PartialProfileGroup<ProfileGroup>[] {
        return this.tree.rootGroups()
    }

    /** The "Recently launched" block, resolved against the unfiltered tree */
    get recentProfiles (): PartialProfile<Profile>[] {
        return this.recent.resolve(this.tree.snapshot().raw)
    }

    launchProfile<P extends Profile> (profile: PartialProfile<P>): Promise<any> {
        return this.launcher.launch(profile)
    }

    /** A double click or Enter: the profile's open tab when there is one, unless Alt asks for another */
    async openProfile<P extends Profile> (profile: PartialProfile<P>, event?: KeyboardEvent|MouseEvent): Promise<any> {
        if (this.settings.focusOpenTab && !event?.altKey && this.sessions.focusOpenTab(profile)) {
            return
        }
        return this.launchProfile(profile)
    }

    /** The whole row: a relaunch, nothing else */
    launchRecentProfile (profile: PartialProfile<Profile>, event: MouseEvent): void {
        event.preventDefault()
        void this.launchProfile(profile)
    }

    /** Selects what the field holds, so a second search replaces the first; deferred until the field renders */
    focusFilter (): void {
        if (!this.settings.showFilter) {
            return
        }
        // A hidden sidebar's field cannot take the focus: asking for it is asking to see the sidebar
        this.services.visibility.setHidden(false)
        this.workspaces.hiddenPanel.set(false)
        setTimeout(() => {
            this.tree.filterInput?.focus()
            this.tree.filterInput?.select()
        })
    }

    /** The language's table loads after the config save that switched it: "Pinned" waits for it */
    onLanguageChanged (): void {
        void this.tree.refreshKeepingView()
    }

    toggleActiveOnly (): void {
        this.workspaces.toggleActiveOnly()
        this.tree.narrowingChanged()
    }

    toggleGroupCollapse (group: TreeGroup): void {
        this.tree.toggleCollapse(group)
    }

    /** Every folder and the three blocks, or all of it back open; never over search results */
    toggleCollapseAll (): void {
        if (this.tree.filtering) {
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
        this.menu.close()
    }

    /** Whether document mouse moves matter right now (a drag or a resize); the view only forwards them then */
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

    /**
     * Closes the menus on a click outside them. The target is checked: a
     * menu item's stopPropagation() does not keep a document listener quiet.
     */
    onDocumentClick (event: MouseEvent): void {
        const target = event.target as HTMLElement
        if (target.closest(POPUP_SELECTOR)) {
            return
        }
        this.menu.close()
        // Click away to deselect; a profile row's own click reads the modifiers, and the selection bar is its readout
        if (!target.closest('[data-profile-row], .selection-bar')) {
            this.selection.clear()
        }
    }

    /** After a block is switched off, nothing keeps acting through a control that is gone */
    private reconcileHiddenBlocks (): void {
        this.workspaces.reconcile()
        if (!this.settings.showFilter && this.tree.filter.peek()) {
            void this.tree.setFilter('')
        }
    }
}
