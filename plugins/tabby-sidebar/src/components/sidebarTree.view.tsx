import { createEffect, For, Match, onCleanup, Show, Switch, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    AppChromeService, Badge, Button, Collapsible, CollapsibleChevron, CollapsibleContent, CollapsibleTrigger, ConfirmDialog,
    ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent,
    ContextMenuSubTrigger, Dropdown, Input, PointContextMenu, PointPopover, Resizable, ResizableHandle, ResizablePanel, createResizableController, Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel, cn, dragState, draggable, dropList, useInjector, useSubscription, useTranslate, TranslateService,
    type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
} from 'tabby-core'
import { SidebarPlusTreeComponent } from './sidebarTree.component'
import { ProfileIcon } from './profileIcon'
import { dragPreview, toCdkDragDrop } from './dragDrop'
import { SidebarPlusTransfers, setTransfersCollapsed, transfersCollapsed } from './transfers.component.tsx'
import { SidebarPlusTransfersService } from '../transfersRegistry.service'
import './sidebarTree.component.css'

type Group = PartialProfileGroup<ProfileGroup> & { collapsed?: boolean, children?: Group[], profiles?: PartialProfile<Profile>[] }

/** Drag groups of tabby-core's dnd: folders exchange with folders, profiles with profile lists (cdkDropListConnectedTo). */
const GROUPS_DND = 'sidebar-plus-groups'
const PROFILES_DND = 'sidebar-plus-profiles'

/** Field height of the filter row and the popups, level with their `sm` buttons */
const SMALL_FIELD = 'tw:h-7 tw:px-2'

/** A collapsed block's panel: its header (1.6rem) and the padding above it */
const BLOCK_HEADER = '1.85rem'
const BLOCK_DEFAULT_PX = 140
const SIZES_KEY = 'sidebarPlusPanelSizes'
type BlockId = 'sessions' | 'tunnels' | 'recent' | 'transfers'

export interface SidebarTreeViewProps {
    /** Gives the owner the controller (tests, the mount service) */
    api?: (ctrl: SidebarPlusTreeComponent) => void
}

/**
 * The sidebar (was `sidebarTree.component.pug`). All state and logic is in
 * `SidebarPlusTreeComponent`, a ReactiveController: the view reads its fields
 * and calls its methods, and re-renders after them.
 */
export function SidebarTreeView (props: SidebarTreeViewProps): JSX.Element {
    const injector = useInjector()
    const ctrl = injector.instantiate(SidebarPlusTreeComponent)
    const t = useTranslate()
    props.api?.(ctrl)
    // The controller translates with `instant()`: re-read it when the language changes
    useSubscription(injector.get(TranslateService).onLangChange, () => ctrl.$changed())

    /** A plain array reached through the controller, re-read on every change (in-place mutations included). */
    const list = <T,>(arr: T[]|null|undefined): T[] => {
        ctrl.$version.track()
        return arr ? [...arr] : []
    }
    const px = (n: number) => `${n}px`

    // Angular lifecycle
    void ctrl.ngOnInit()
    onCleanup(() => ctrl.ngOnDestroy())

    // The top left corner: while the sidebar leaves room for the macOS
    // traffic lights itself, the tab bar drops its own inset (was a
    // `body:has(...)` CSS rule).
    const chrome = injector.get(AppChromeService)
    createEffect(() => ctrl.macInset && ctrl.hiddenAttr === null, owns => {
        chrome.claimCorner('top-left', 'sidebar-plus-tree', owns)
    })
    onCleanup(() => chrome.claimCorner('top-left', 'sidebar-plus-tree', false))

    // @HostListener('document:…').
    // A menu item acts on pointerup and its menu is gone by the click, which
    // would then land outside and close the form popup the item just opened.
    let downInMenu = false
    const onDown = (e: PointerEvent) => {
        downInMenu = !!(e.target as Element).closest?.('.tabby-context-menu, .tabby-dropdown-menu')
    }
    const onClick = (e: MouseEvent) => {
        if (!downInMenu) {
            ctrl.onDocumentClick(e)
        }
        downInMenu = false
    }
    const onMove = (e: MouseEvent) => {
        if (ctrl.$quiet(() => ctrl.tracksPointer)) {
            ctrl.onMouseMove(e)
        }
    }
    const onUp = () => {
        if (ctrl.$quiet(() => ctrl.tracksPointer)) {
            ctrl.stopResize()
        }
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('click', onClick)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    onCleanup(() => {
        window.removeEventListener('pointerdown', onDown, true)
        window.removeEventListener('click', onClick)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
    })

    /** `cdk-drop-list-receiving` / `cdk-drop-list-dragging`, kept for the SCSS written against CDK */
    const dndClasses = (group: string) => {
        const drag = dragState()
        return {
            'cdk-drop-list-receiving': drag?.group === group,
            'cdk-drop-list-dragging': drag?.group === group,
        }
    }

    const icon = (g: { icon?: string|null }) => g.icon ?? 'nf nf-fa-folder_o'
    const groupName = (g: Group) => g.name || t('Ungrouped')

    const groupDraggable = (group: Group) => draggable({
        data: group,
        disabled: () => !ctrl.w(group).editable || ctrl.filtering,
        previewClass: 'sidebar-plus-drag-preview',
        preview: () => dragPreview('group-drag-preview', icon(group), group.color, groupName(group)),
        onDragStart: () => ctrl.onGroupDragStarted(group as any),
        onDragEnd: () => ctrl.onGroupDragEnded(),
    })

    const groupList = (data: () => Group[], parent: () => string|null) => dropList({
        group: GROUPS_DND,
        data,
        onDrop: e => void ctrl.onGroupDrop(toCdkDragDrop(e) as any, parent()),
        overClass: 'cdk-drop-list-dragging-over',
    })

    // A profile can show in two folders (Pinned and its own), so its tree value names the folder too
    const groupValue = (g: Group) => `g:${g.id}`
    const profileValue = (g: Group, p: PartialProfile<Profile>) => `p:${JSON.stringify([g.id, p.id])}`

    // The tree's expanded branches mirror each folder's `collapsed`, which the controller persists
    const allGroups = (): Group[] => {
        const out: Group[] = []
        const walk = (groups: Group[]) => {
            for (const g of groups) {
                out.push(g)
                walk(g.children ?? [])
            }
        }
        walk(ctrl.rootGroups as Group[])
        return out
    }
    const expanded = () => allGroups().filter(g => !ctrl.w(g).collapsed).map(groupValue)
    const onExpandedChange = (next: string[]) => {
        const open = new Set(next)
        for (const g of allGroups()) {
            if (open.has(groupValue(g)) === !!ctrl.w(g).collapsed) {
                ctrl.toggleGroupCollapse(g as any)
            }
        }
    }
    // Enter on a profile launches it; a click only selects, as before (double click launches)
    const onAction = (value: string, details: { source: string }) => {
        if (details.source !== 'keyboard' || !value.startsWith('p:')) {
            return
        }
        const [groupId, profileId] = JSON.parse(value.slice(2)) as [string, string]
        const profile = allGroups().find(g => g.id === groupId)?.profiles?.find(p => p.id === profileId)
        if (profile) {
            void ctrl.launchProfile(profile)
        }
    }

    /** A row's icon button; the row's CSS decides when it shows */
    const RowAction = (p: { icon: string, label: string, tabIndex?: number, onClick: (e: MouseEvent) => void }): JSX.Element =>
        <Button variant='ghost' size='icon-sm' class='action' title={p.label} aria-label={p.label} tabindex={p.tabIndex} onClick={e => p.onClick(e)}>
            <span class={['nf nf-fw', p.icon]} />
        </Button>

    function ProfileRow (rowProps: { profile: PartialProfile<Profile>, group: Group, depth: number }): JSX.Element {
        const profile = rowProps.profile
        const group = rowProps.group
        const status = () => ctrl.getProfileStatus(profile)
        return <TreeItem value={profileValue(group, profile)} label={profile.name ?? ''}><TreeItemLabel
            class={cn('tree-item', {
                selected: ctrl.isProfileSelected(profile),
                'keyboard-active': profile.id === ctrl.keyboardProfileId && group.id === ctrl.keyboardGroupId,
                'drag-hidden': ctrl.isHiddenWhileDragging(profile),
            })}
            ref={draggable({
                data: profile,
                disabled: () => ctrl.filtering,
                previewClass: 'sidebar-plus-drag-preview',
                preview: () => dragPreview(
                    'profile-drag-preview', profile.icon, profile.color, profile.name ?? '',
                    ctrl.selectedProfileIds.size > 1 && ctrl.isProfileSelected(profile) ? ctrl.selectedProfileIds.size - 1 : undefined,
                ),
                onDragStart: () => ctrl.onProfileDragStarted(profile),
                onDragEnd: () => ctrl.onProfileDragEnded(),
            })}
            data-profile-row='1'
            data-profile-id={profile.id}
            onClick={e => ctrl.onProfileClick(profile, group, e)}
            onDblClick={() => void ctrl.launchProfile(profile)}
            onContextMenu={e => ctrl.onProfileContextMenu(e, profile)}
            style={{ 'padding-left': px((rowProps.depth + 2) * ctrl.indentStep) }}
        >
            <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={ctrl.w(profile).icon} color={profile.color} /></div>
            <span
                class={['status-dot', 'tw:ms-1', { 'status-dot-connected': status() === 'connected', 'status-dot-error': status() === 'error' }]}
                title={status() === 'connected' ? t('Connected') : status() === 'error' ? t('Disconnected') : t('No session')}
            />
            <span class='tw:ms-2 no-wrap item-name' title={ctrl.w(profile).name}>{profile.name}</span>
            <Show when={ctrl.tagPills.get(profile.id ?? '')}>{pills =>
                <div class='profile-tags tw:ms-1'>
                    <For each={pills()}>{pill =>
                        <Badge variant='outline' class='profile-tag' title={pill.text} style={{ '--sidebar-plus-tag-hue': String(pill.hue) }}>{pill.text}</Badge>
                    }</For>
                </div>
            }</Show>
            <Show when={ctrl.isFavorite(profile)}><div class='nf nf-fw nf-fa-star tw:ms-1 favorite-badge' /></Show>
            <Show when={ctrl.hasNote(profile.id)}>
                <div class='nf nf-fw nf-fa-note_sticky tw:ms-1 note-badge' title={ctrl.noteFor(profile.id)} />
            </Show>
            <Show when={ctrl.tunnelCount(profile)}>
                <Badge variant='outline' class='tunnel-badge tw:ms-1' title={t('{count} tunnel(s) mounted on this session', { count: ctrl.tunnelCount(profile) })}>
                    <span class='nf nf-fa-link' />
                </Badge>
            </Show>
            <Show when={!ctrl.tunnelCount(profile) && ctrl.configuredTunnelCount(profile)}>
                <Badge variant='outline' class='tunnel-badge tunnel-badge-idle tw:ms-1' title={t('{count} tunnel(s) configured: mounted when the session launches', { count: ctrl.configuredTunnelCount(profile) })}>
                    <span class='nf nf-fa-link' />
                </Badge>
            </Show>
            <Show when={ctrl.transferActivity(profile)?.up}>
                <div class='transfer-activity tw:ms-1' title={t('Upload in progress')}><div class='nf nf-fw nf-fa-arrow_up' /></div>
            </Show>
            <Show when={ctrl.transferActivity(profile)?.down}>
                <div class='transfer-activity tw:ms-1' title={t('Download in progress')}><div class='nf nf-fw nf-fa-arrow_down' /></div>
            </Show>
            {/* Out of the tab order: the tree's arrow keys own focus, Enter launches */}
            <div class='actions'>
                <RowAction
                    icon={ctrl.isFavorite(profile) ? 'nf-fa-star' : 'nf-fa-star_o'}
                    label={ctrl.isFavorite(profile) ? t('Remove from favorites') : t('Add to favorites')}
                    tabIndex={-1}
                    onClick={e => ctrl.toggleFavorite(profile, e)}
                />
                <RowAction icon='nf-fa-play' label={t('Launch the session')} tabIndex={-1} onClick={() => void ctrl.launchProfile(profile)} />
            </div>
        </TreeItemLabel></TreeItem>
    }

    /** `ng-template#recursiveGroup` */
    function GroupNode (nodeProps: { group: Group, depth: number }): JSX.Element {
        const group = nodeProps.group
        const depth = nodeProps.depth
        return <TreeItem value={groupValue(group)} label={groupName(ctrl.w(group))}>
            <TreeItemLabel
                class={cn('tree-item', { 'sidebar-plus-nest-target': ctrl.isNestTarget(group as any) })}
                data-group-id={group.id}
                onContextMenu={e => ctrl.onGroupContextMenu(e, group as any)}
                style={{ 'padding-left': px(depth * ctrl.indentStep) }}
            >
                <TreeItemIndicator class='fw-20' />
                <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={icon(ctrl.w(group))} color={group.color} /></div>
                <span class='tw:ms-2 tw:me-auto item-name' title={ctrl.w(group).name}>{groupName(ctrl.w(group))}</span>
                <Show when={ctrl.isFavoriteGroup(group)}><div class='nf nf-fw nf-fa-star tw:ms-1 favorite-badge' /></Show>
                <Show when={ctrl.hasNote(group.id)}>
                    <div class='nf nf-fw nf-fa-note_sticky tw:ms-1 note-badge' title={ctrl.noteFor(group.id)} />
                </Show>
            </TreeItemLabel>
            {/* Kept mounted (hidden) while collapsed, so a collapsed folder is still a drop target */}
            <TreeGroup>
            <div
                id={`profiles-${group.id}`}
                class={dndClasses(PROFILES_DND)}
                ref={dropList({
                    group: PROFILES_DND,
                    data: () => group.profiles ?? [],
                    onDrop: e => void ctrl.onProfileDrop(toCdkDragDrop(e) as any, group),
                    onEnter: () => ctrl.onProfileListEntered(group as any),
                    onExit: () => ctrl.onProfileListExited(group as any),
                    overClass: 'cdk-drop-list-dragging-over',
                })}
            >
                <For each={list(group.profiles)}>{profile =>
                    <ProfileRow profile={profile} group={group} depth={depth} />
                }</For>
            </div>
            <div
                id={`groups-${group.id}`}
                class={dndClasses(GROUPS_DND)}
                ref={groupList(() => group.children ?? [], () => group.id)}
            >
                <For each={list(group.children)}>{child =>
                    <div ref={groupDraggable(child)}>
                        <GroupNode group={child} depth={depth + 1} />
                    </div>
                }</For>
            </div>
            </TreeGroup>
        </TreeItem>
    }

    // Kobalte closes a menu after its item's onSelect: leave alone the form popup that item may have opened
    const onMenuClose = () => {
        if (ctrl.isMenuMode || ctrl.isWorkspaceMenuMode) {
            ctrl.closeContextMenu()
        }
    }

    const MenuIcon = (p: { class: string }): JSX.Element => <div class={['nf nf-fw', p.class]} />

    const MenuHeader = (p: { name: string, children?: JSX.Element }): JSX.Element => <>
        <ContextMenuLabel>
            {p.children}
            <span class='tw:truncate'>{p.name}</span>
        </ContextMenuLabel>
        <ContextMenuSeparator />
    </>

    const MoveSelectionHere = (p: { group: Group }): JSX.Element =>
        <ContextMenuItem onSelect={() => void ctrl.moveSelectionToGroup(p.group)}>
            <MenuIcon class='nf-fa-arrow_right_to_bracket' />
            {t('Move the selection here ({count})', { count: ctrl.selectedProfileIds.size })}
        </ContextMenuItem>

    const TemplateItem = (p: { entry: SidebarPlusTreeComponent['profileTemplates'][number] }): JSX.Element =>
        <button type='button' class='sidebar-plus-plain create-profile-item' onClick={() => void ctrl.pickProfileTemplate(p.entry)}>
            <ProfileIcon class='tw:me-2' icon={p.entry.template.icon} />
            <span>{p.entry.template.name}</span>
        </button>

    const NewEntries = (): JSX.Element => <>
        <ContextMenuItem onSelect={() => ctrl.openCreateGroupPrompt()}>
            <MenuIcon class='nf-fa-folder_plus' />{t('New folder...')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void ctrl.openCreateProfilePicker()}>
            <MenuIcon class='nf-fa-plus' />{t('New profile...')}
        </ContextMenuItem>
    </>

    const RenameAndIcon = (): JSX.Element => <>
        <ContextMenuItem onSelect={() => ctrl.openRenamePrompt()}>
            <MenuIcon class='nf-fa-i_cursor' />{t('Rename...')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void ctrl.openIconPicker()}>
            <MenuIcon class='nf-fa-icons' />{t('Change the icon...')}
        </ContextMenuItem>
    </>

    const ManageTrigger = (): JSX.Element =>
        <ContextMenuSubTrigger><MenuIcon class='nf-fa-sliders' />{t('Manage')}</ContextMenuSubTrigger>

    const MoreTrigger = (): JSX.Element =>
        <ContextMenuSubTrigger><MenuIcon class='nf-fa-ellipsis' />{t('More')}</ContextMenuSubTrigger>

    const SnippetsEntry = (): JSX.Element => <Show when={ctrl.showSnippets}>
        <ContextMenuItem onSelect={() => void ctrl.openSnippetsModal()}>
            <MenuIcon class='nf-fa-terminal' />Snippets...
        </ContextMenuItem>
    </Show>

    const HideEntry = (): JSX.Element => <Show when={ctrl.activeWorkspace}>
        <ContextMenuItem onSelect={() => void ctrl.hideInActiveWorkspace()}>
            <MenuIcon class='nf-fa-eye_slash' />{t('Hide in this workspace')}
        </ContextMenuItem>
    </Show>

    /** The workspace menu's actions, for the right-click menu and the switcher's Manage submenu; `target` points them at the workspace */
    const WorkspaceActions = (p: { target?: () => void }): JSX.Element => {
        const run = (action: () => unknown) => () => {
            p.target?.()
            void action()
        }
        return <>
            <ContextMenuItem onSelect={run(() => ctrl.openRenameWorkspacePrompt())}>
                <MenuIcon class='nf-fa-i_cursor' />{t('Rename...')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={run(() => ctrl.openIconPicker())}>
                <MenuIcon class='nf-fa-icons' />{t('Icon...')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={run(() => ctrl.openWorkspaceColorPicker())}>
                <MenuIcon class='nf-fa-palette' />{t('Color...')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={run(() => ctrl.copyWorkspace())}>
                <MenuIcon class='nf-fa-copy' />{t('Copy (JSON)')}
            </ContextMenuItem>
            <ContextMenuItem variant='destructive' onSelect={run(() => ctrl.confirmDeleteWorkspacePrompt())}>
                <MenuIcon class='nf-fa-trash' />{t('Delete')}
            </ContextMenuItem>
        </>
    }

    // Kobalte gives focus back to the bar as the menu closes, and focus leaving a popup an item just opened closes it
    const keepFocusForPopup = {
        onCloseAutoFocus: (e: Event) => {
            if (!ctrl.isMenuMode) {
                e.preventDefault()
            }
        },
    } as object

    // Popups opened from the switcher menu sit under its bar
    let switcherBar: HTMLElement|undefined
    const switcherAnchor = () => {
        const rect = switcherBar?.getBoundingClientRect()
        return { x: Math.round(rect?.left ?? 0), y: Math.round(rect?.bottom ?? 0) }
    }

    /** The form popup of the current mode, if any; they share one popover at contextMenuX/Y */
    const popupTitle = (): string|null => {
        if (ctrl.isRenameMode) {
            return t('Rename')
        }
        if (ctrl.isCreateGroupMode) {
            return t('New folder')
        }
        if (ctrl.isCreateProfileMode) {
            return t('New Profile')
        }
        if (ctrl.isCreateWorkspaceMode) {
            return t('New workspace')
        }
        if (ctrl.isRenameWorkspaceMode && ctrl.contextMenuWorkspace) {
            return t('Rename the workspace')
        }
        if (ctrl.isWorkspaceColorMode && ctrl.contextMenuWorkspace) {
            return t('Workspace color')
        }
        return null
    }

    // Kept through the dialogs' closing animation, when the controller has already let go of the target
    let deletedProfileName = ''
    const profileToDelete = () => {
        const profile = ctrl.isConfirmDeleteProfileMode ? ctrl.contextMenuProfile : null
        if (profile) {
            deletedProfileName = profile.name ?? ''
        }
        return profile
    }
    let deletedWorkspaceName = ''
    const workspaceToDelete = () => {
        const workspace = ctrl.isConfirmDeleteWorkspaceMode ? ctrl.contextMenuWorkspace : null
        if (workspace) {
            deletedWorkspaceName = workspace.name
        }
        return workspace
    }

    // The tree and the live blocks under it share one resizable column. Each block's
    // height is saved in pixels, so it survives blocks coming and going.
    const transfers = injector.get(SidebarPlusTransfersService)
    const blocks: Record<BlockId, { shown: () => boolean, collapsed: () => boolean, toggle: () => void }> = {
        sessions: {
            shown: () => !!(ctrl.showActiveSessions && (ctrl.activeSessions.length || ctrl.tunnelSessionRows.length)),
            collapsed: () => ctrl.activeSessionsCollapsed,
            toggle: () => ctrl.toggleActiveSessions(),
        },
        tunnels: {
            shown: () => !!(ctrl.showTunnels && ctrl.activeTunnels.length),
            collapsed: () => ctrl.activeTunnelsCollapsed,
            toggle: () => ctrl.toggleActiveTunnels(),
        },
        recent: {
            shown: () => !!(ctrl.showRecentProfiles && ctrl.recentProfiles.length),
            collapsed: () => ctrl.recentProfilesCollapsed,
            toggle: () => ctrl.toggleRecentProfiles(),
        },
        transfers: {
            shown: () => !!(ctrl.showTransfers && transfers.entries.length),
            collapsed: transfersCollapsed,
            toggle: () => setTransfersCollapsed(!transfersCollapsed()),
        },
    }
    const blockOrder: BlockId[] = ['sessions', 'tunnels', 'recent', 'transfers']
    const panelId = (id: BlockId) => `sidebar-plus-panel-${id}`
    let savedSizes: Partial<Record<BlockId, number>> = {}
    try {
        savedSizes = JSON.parse(window.localStorage[SIZES_KEY] ?? '{}')
    } catch { }
    const panels = createResizableController()
    let panelGroup: HTMLElement|undefined
    let groupObserver: ResizeObserver|undefined
    onCleanup(() => groupObserver?.disconnect())
    const blockSize = (id: BlockId) => `${savedSizes[id] ?? BLOCK_DEFAULT_PX}px` as const

    // A drag past a block's minimum collapses it, and one out of collapsed opens it: follow either way
    const onLayoutCommit = (layout: number[]) => {
        const shown = blockOrder.filter(id => ctrl.$quiet(() => blocks[id].shown()))
        const height = panelGroup?.clientHeight ?? 0
        shown.forEach((id, i) => {
            const collapsed = panels.isCollapsed(panelId(id))
            if (collapsed !== ctrl.$quiet(() => blocks[id].collapsed())) {
                blocks[id].toggle()
            }
            if (!collapsed && height && layout[i + 1] !== undefined) {
                savedSizes[id] = Math.round(layout[i + 1] / 100 * height)
            }
        })
        window.localStorage[SIZES_KEY] = JSON.stringify(savedSizes)
    }
    // Every block keeps its height and the tree takes what a collapse frees or an expansion needs
    const relayout = () => {
        const height = panelGroup?.clientHeight ?? 0
        if (!height) {
            return
        }
        const header = parseFloat(BLOCK_HEADER) * parseFloat(getComputedStyle(document.documentElement).fontSize)
        const shown = blockOrder.filter(b => ctrl.$quiet(() => blocks[b].shown()))
        const sizes = shown.map(b => ctrl.$quiet(() => blocks[b].collapsed()) ? header : savedSizes[b] ?? BLOCK_DEFAULT_PX)
        const tree = Math.max(0, height - sizes.reduce((a, b) => a + b, 0))
        panels.setLayout([tree, ...sizes].map(px => px / height * 100))
    }
    const toggleBlock = (id: BlockId) => {
        blocks[id].toggle()
        relayout()
    }
    // Also once the group is measured, and whenever a block comes or goes
    createEffect(() => blockOrder.filter(b => blocks[b].shown()).join(), () => {
        requestAnimationFrame(relayout)
    })

    /** A block's header; its collapse goes through toggleBlock so the panel follows */
    const BlockHeader = (p: { id: BlockId, title: string, count: number }): JSX.Element =>
        <button type='button' class='sidebar-plus-plain active-sessions-header' aria-expanded={!blocks[p.id].collapsed() ? 'true' : 'false'} onClick={() => toggleBlock(p.id)}>
            <div class={['nf nf-fw tw:me-1', blocks[p.id].collapsed() ? 'nf-fa-chevron_right' : 'nf-fa-chevron_down']} />
            <span class='tw:me-auto'>{p.title}</span>
            <Badge variant='secondary' class='active-sessions-count'>{p.count}</Badge>
        </button>

    function BlockPanel (p: { id: BlockId, children: JSX.Element }): JSX.Element {
        return <Show when={blocks[p.id].shown()}>
            <ResizableHandle class='sidebar-plus-handle' />
            <ResizablePanel
                id={panelId(p.id)}
                class='live-block'
                defaultSize={ctrl.$quiet(() => blocks[p.id].collapsed()) ? BLOCK_HEADER : blockSize(p.id)}
                minSize='4rem'
                collapsible
                collapsedSize={BLOCK_HEADER}
            >
                {p.children}
            </ResizablePanel>
        </Show>
    }

    const enter = (e: KeyboardEvent, ok: () => void, cancel?: () => void) => {
        if (e.key === 'Enter') {
            ok()
        } else if (e.key === 'Escape' && cancel) {
            cancel()
        }
    }

    const collapseButton = () => <Button variant='ghost' size='sm' class='filter-bar-toggle sidebar-plus-collapse' onClick={() => ctrl.collapseSidebar()} title={t('Collapse the sidebar')} aria-label={t('Collapse the sidebar')}>
        <div class='nf nf-fw nf-fa-angles_left' />
    </Button>

    return <>
    <Show when={ctrl.collapsed}>
        <div class={['sidebar-plus-rail', { 'sidebar-plus-mac-inset': ctrl.macInset }]}>
            <button type='button' class='sidebar-plus-plain sidebar-plus-rail-button sidebar-plus-rail-expand' onClick={() => ctrl.expandSidebar()} title={t('Expand the sidebar')} aria-label={t('Expand the sidebar')}>
                <div class='nf nf-fw nf-fa-angles_right' />
            </button>
            <button type='button' class='sidebar-plus-plain sidebar-plus-rail-button sidebar-plus-rail-hide' onClick={() => ctrl.hideSidebar()} title={t('Hide the sidebar')} aria-label={t('Hide the sidebar')}>
                <div class='nf nf-fw nf-fa-eye_slash' />
            </button>
        </div>
    </Show>
    <div
        class={['sidebar-plus-tree-host', {
            'sidebar-plus-compact-rows': ctrl.compactRows,
            'sidebar-plus-wrap-names': ctrl.wrapNames,
            'sidebar-plus-wrap-unlimited': ctrl.wrapNamesUnlimited,
            'sidebar-plus-mac-inset': ctrl.macInset,
        }]}
        hidden={ctrl.hiddenAttr === null ? undefined : true}
        style={{ width: px(ctrl.panelWidth) }}
    >
        <div class='tw:p-2 sidebar-plus-content tw:flex tw:flex-col'>

            <Show when={ctrl.showActiveToggle || (ctrl.showWorkspaces && ctrl.workspaceSelectorMode === 'tabs')}>
                <div class='workspace-bar tw:flex tw:items-center tw:flex-wrap'>
                    <Show when={ctrl.showActiveToggle}>
                        <button type='button' class={['sidebar-plus-plain workspace-tab workspace-tab-active-only', { active: ctrl.activeOnly }]} aria-pressed={ctrl.activeOnly ? 'true' : 'false'} onClick={() => ctrl.toggleActiveOnly()} title={t('Only the profiles with an open tab')}>
                            <div class='nf nf-fw nf-fa-plug tw:me-1' />
                            <span>{t('Active')}</span>
                        </button>
                    </Show>
                    <Show when={ctrl.showWorkspaces && ctrl.workspaceSelectorMode === 'tabs'}>
                        <button type='button' class={['sidebar-plus-plain workspace-tab', { active: ctrl.activeWorkspaceId === 'all' }]} aria-pressed={ctrl.activeWorkspaceId === 'all' ? 'true' : 'false'} onClick={() => ctrl.selectWorkspace('all')}>{t('All')}</button>
                        <For each={list(ctrl.workspaces)}>{ws =>
                            <button
                                type='button'
                                class={['sidebar-plus-plain workspace-tab', { active: ctrl.activeWorkspaceId === ws.id }]}
                                aria-pressed={ctrl.activeWorkspaceId === ws.id ? 'true' : 'false'}
                                onClick={() => ctrl.selectWorkspace(ws.id)}
                                onContextMenu={e => ctrl.onWorkspaceTabContextMenu(e, ws)}
                                title={ctrl.w(ws).name}
                            >
                                <Show when={ctrl.w(ws).icon}><ProfileIcon class='tw:me-1' icon={ws.icon} /></Show>
                                <span>{ctrl.w(ws).name}</span>
                                <Show when={ctrl.w(ws).color}><div class='workspace-color-dot' style={{ 'background-color': ws.color }} /></Show>
                            </button>
                        }</For>
                        <button type='button' class='sidebar-plus-plain workspace-tab workspace-tab-add' onClick={e => ctrl.openCreateWorkspacePrompt(e)} title={t('New workspace')} aria-label={t('New workspace')}>
                            <div class='nf nf-fw nf-fa-plus' />
                        </button>
                    </Show>
                </div>
            </Show>

            <Show when={ctrl.showWorkspaces && ctrl.workspaceSelectorMode === 'dropdown'}>
                <Dropdown open={ctrl.workspaceSwitcherOpen} onOpenChange={open => { ctrl.workspaceSwitcherOpen = open }}>
                    <Dropdown.Toggle
                        class='sidebar-plus-plain workspace-bar-compact tw:flex tw:items-center'
                        ref={el => { switcherBar = el }}
                        title={ctrl.activeWorkspace?.name ?? t('All')}
                    >
                        <Show when={ctrl.activeWorkspace?.icon}><ProfileIcon class='tw:me-1' icon={ctrl.activeWorkspace?.icon} /></Show>
                        <span class='tw:me-auto no-wrap'>{ctrl.activeWorkspace?.name ?? t('All')}</span>
                        <Show when={ctrl.activeWorkspace?.color}>
                            <div class='workspace-color-dot' style={{ 'background-color': ctrl.activeWorkspace?.color }} />
                        </Show>
                        <div class='nf nf-fw nf-fa-chevron_down tw:ms-1' />
                    </Dropdown.Toggle>
                    <Dropdown.Menu class='workspace-switcher-menu' {...keepFocusForPopup}>
                        <Dropdown.Item active={ctrl.activeWorkspaceId === 'all'} onSelect={() => ctrl.selectWorkspace('all')}>{t('All')}</Dropdown.Item>
                        <For each={list(ctrl.workspaces)}>{ws =>
                            <Dropdown.Item active={ctrl.activeWorkspaceId === ws.id} onSelect={() => ctrl.selectWorkspace(ws.id)} title={ctrl.w(ws).name} textValue={ws.name}>
                                <Show when={ctrl.w(ws).icon}><ProfileIcon icon={ws.icon} /></Show>
                                <span class='tw:me-auto no-wrap'>{ctrl.w(ws).name}</span>
                                <Show when={ctrl.w(ws).color}><div class='workspace-color-dot' style={{ 'background-color': ws.color }} /></Show>
                            </Dropdown.Item>
                        }</For>
                        <Dropdown.Divider />
                        <Dropdown.Item onSelect={() => ctrl.openCreateWorkspaceFromSwitcher(switcherAnchor())}>
                            <MenuIcon class='nf-fa-plus' />{t('New workspace...')}
                        </Dropdown.Item>
                        <Show when={ctrl.workspaces.length}>
                            <ContextMenuSub overlap gutter={4}>
                                <ManageTrigger />
                                <ContextMenuSubContent>
                                    <For each={list(ctrl.workspaces)}>{ws =>
                                        <ContextMenuSub overlap gutter={4}>
                                            <ContextMenuSubTrigger textValue={ws.name}>
                                                <Show when={ctrl.w(ws).icon} fallback={<MenuIcon class='nf-fa-layer_group' />}><ProfileIcon icon={ws.icon} /></Show>
                                                <span class='tw:truncate'>{ctrl.w(ws).name}</span>
                                            </ContextMenuSubTrigger>
                                            <ContextMenuSubContent>
                                                <WorkspaceActions target={() => ctrl.targetWorkspaceFromSwitcher(ws, switcherAnchor())} />
                                            </ContextMenuSubContent>
                                        </ContextMenuSub>
                                    }</For>
                                </ContextMenuSubContent>
                            </ContextMenuSub>
                        </Show>
                    </Dropdown.Menu>
                </Dropdown>
            </Show>

            <Show when={ctrl.showFilter}>
                <div class='tw:flex tw:items-center tw:gap-1 tw:mb-1'>
                    <Input
                        ref={el => ctrl.$quiet(() => { ctrl.filterInput = { nativeElement: el } })}
                        class={cn(SMALL_FIELD, 'sidebar-plus-filter')}
                        value={ctrl.filter}
                        placeholder={t('Filter (Ctrl+F)')}
                        onInput={e => {
                            ctrl.filter = e.currentTarget.value
                            void ctrl.onFilterChange()
                        }}
                        onKeyDown={e => {
                            ctrl.onFilterKeydown(e)
                            if (e.key === 'Escape') {
                                ctrl.clearFilter()
                            }
                        }}
                    />
                    <Show when={ctrl.activeWorkspace}>
                        <Button variant='ghost' size='sm' class={cn('filter-bar-toggle', ctrl.showHiddenPanel && 'active')} onClick={() => { ctrl.showHiddenPanel = !ctrl.showHiddenPanel }} title={t('Hidden items in this workspace')}>
                            <div class='nf nf-fw nf-fa-eye_slash' />
                        </Button>
                    </Show>
                    <Button variant='ghost' size='sm' class='filter-bar-toggle' disabled={ctrl.filtering} onClick={() => ctrl.toggleCollapseAll()} title={ctrl.anyGroupExpanded ? t('Collapse all') : t('Expand all')}>
                        <div class={['nf nf-fw ', ctrl.anyGroupExpanded ? 'nf-fa-down_left_and_up_right_to_center' : 'nf-fa-up_right_and_down_left_from_center']} />
                    </Button>
                    {collapseButton()}
                </div>
            </Show>
            <Show when={!ctrl.showFilter}>
                <div class='tw:flex tw:justify-end tw:mb-1'>{collapseButton()}</div>
            </Show>

            <Show when={(ctrl.selectionActive || ctrl.selectionNotice)}>
                <div class='selection-bar'>
                    <Show when={ctrl.selectionNotice} fallback={<>
                        <div class='tw:flex tw:items-center'>
                            <span class='tw:me-auto'>{t('{count, plural, one {# profile selected} other {# profiles selected}}', { count: ctrl.selectedProfileIds.size })}</span>
                            <Button variant='ghost' size='icon-sm' class='selection-clear' onClick={() => ctrl.clearSelection()} title={t('Clear the selection')} aria-label={t('Clear the selection')}>
                                <div class='nf nf-fw nf-fa-xmark' />
                            </Button>
                        </div>
                        <div class='selection-hint'>{t('Drag the selection, or right-click the destination folder')}</div>
                    </>}>
                        <div class='tw:flex tw:items-center'>
                            <div class='nf nf-fw nf-fa-check tw:me-2' />
                            <span class='tw:me-auto'>{ctrl.selectionNotice}</span>
                        </div>
                    </Show>
                </div>
            </Show>

            <Resizable
                class='sidebar-plus-panels'
                orientation='vertical'
                controller={panels}
                onLayoutCommit={onLayoutCommit}
                ref={(el: HTMLDivElement) => {
                    panelGroup = el
                    // Blocks keep their pixel height when the window resizes, too
                    if (typeof ResizeObserver !== 'undefined') {
                        groupObserver = new ResizeObserver(() => requestAnimationFrame(relayout))
                        groupObserver.observe(el)
                    }
                }}
            >
            <ResizablePanel id='sidebar-plus-panel-tree' class='tw:flex tw:flex-col' minSize='5rem'>
            <Show when={ctrl.showHiddenPanel}>
                <div class='hidden-items-panel'>
                    <Show when={!ctrl.hiddenGroupsInWorkspace.length && !ctrl.hiddenProfilesInWorkspace.length}>
                        <div class='tw:text-muted-foreground tw:text-sm'>{t('No hidden items in this workspace.')}</div>
                    </Show>
                    <For each={ctrl.hiddenGroupsInWorkspace}>{g =>
                        <div class='hidden-item'>
                            <ProfileIcon class='tw:me-2' icon={icon(g)} color={g.color} />
                            <span class='tw:me-auto no-wrap'>{g.name || t('Ungrouped')}</span>
                            <RowAction icon='nf-fa-eye' label={t('Show again')} onClick={() => void ctrl.restoreGroupInWorkspace(g)} />
                        </div>
                    }</For>
                    <For each={ctrl.hiddenProfilesInWorkspace}>{p =>
                        <div class='hidden-item'>
                            <ProfileIcon class='tw:me-2' icon={p.icon} color={p.color} />
                            <span class='tw:me-auto no-wrap'>{p.name}</span>
                            <RowAction icon='nf-fa-eye' label={t('Show again')} onClick={() => void ctrl.restoreProfileInWorkspace(p)} />
                        </div>
                    }</For>
                </div>
            </Show>

            <Show when={!ctrl.showHiddenPanel}>
                <div
                    class='sidebar-plus-tree tw:h-full'
                    ref={el => ctrl.$quiet(() => { ctrl.treeScroll = { nativeElement: el } })}
                    onContextMenu={e => ctrl.onSidebarContextMenu(e)}
                >
                    <div
                        id='groups-root'
                        class={['tw:flex tw:flex-col tw:p-2 sidebar-plus-tree-container', dndClasses(GROUPS_DND)]}
                        ref={groupList(() => ctrl.rootGroups as Group[], () => null)}
                    >
                        <Tree
                            mode='none'
                            aria-label={t('Profiles')}
                            expanded={expanded()}
                            onExpandedChange={onExpandedChange}
                            onAction={onAction}
                            keepMounted
                        >
                            <For each={list(ctrl.rootGroups as Group[])}>{group =>
                                <div class='root-group' ref={groupDraggable(group)}>
                                    <GroupNode group={group} depth={0} />
                                </div>
                            }</For>
                        </Tree>
                        <Show when={ctrl.narrowedToOpen && !ctrl.rootGroups.length}>
                            <div class='tw:text-muted-foreground tw:text-sm tw:px-2'>{t('No open session in this view.')}</div>
                        </Show>
                    </div>
                </div>
            </Show>

            </ResizablePanel>

            {/* Under the tree: what is open or was just opened, rather than what can be opened */}
                <BlockPanel id='sessions'>
                    <div class='active-sessions'>
                        <BlockHeader id='sessions' title={t('Active sessions')} count={ctrl.activeSessions.length + ctrl.tunnelSessionRows.length} />
                        <Show when={!ctrl.activeSessionsCollapsed}>
                            <div class='active-sessions-list live-block-list'>
                                <For each={list(ctrl.tunnelSessionRows)}>{row =>
                                    <div class='active-session tunnels-only-session' title={row.tooltip}>
                                        <button type='button' class='sidebar-plus-plain row-main' onClick={e => ctrl.openTunnelSessionTunnels(row, e)}>
                                            <span class={['status-dot tw:ms-1', { 'status-dot-connected': row.connected }]} />
                                            <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={row.icon} color={row.color} /></div>
                                            <span class='tw:ms-2 tw:me-auto no-wrap item-name'>{row.name}</span>
                                            <span class='session-uptime no-wrap'>
                                                <div class='nf nf-fw nf-fa-link tw:me-1' />{row.forwardCount}
                                            </span>
                                        </button>
                                        <div class='actions'>
                                            <RowAction icon='nf-md-power_plug_off' label={t('Disconnect')} onClick={e => void ctrl.disconnectTunnelSession(row.profileId, e)} />
                                        </div>
                                    </div>
                                }</For>
                                <For each={list(ctrl.activeSessions)}>{session =>
                                    <button
                                        type='button'
                                        class={['sidebar-plus-plain active-session', { focused: ctrl.w(session).focused }]}
                                        onClick={e => ctrl.focusSession(session, e)}
                                        onMouseEnter={() => ctrl.onSessionHover(session, true)}
                                        onMouseLeave={() => ctrl.onSessionHover(session, false)}
                                        title={ctrl.sessionTooltip(session)}
                                    >
                                        <span class={['status-dot tw:ms-1', ctrl.sessionDotClass(session)]} />
                                        <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={ctrl.w(session).icon} color={session.color} /></div>
                                        <span class='tw:ms-2 tw:me-auto no-wrap item-name'>{ctrl.w(session).name}</span>
                                        <Show when={!ctrl.w(session).transferCount}>
                                            <span class='session-uptime no-wrap'>{ctrl.sessionUptime(session)}</span>
                                        </Show>
                                        <Show when={ctrl.w(session).transferCount}>
                                            <span class='session-transfer no-wrap'>{ctrl.w(session).transferLabel}</span>
                                        </Show>
                                    </button>
                                }</For>
                            </div>
                        </Show>
                    </div>
                </BlockPanel>
                <BlockPanel id='tunnels'>
                    <div class='active-tunnels'>
                        <BlockHeader id='tunnels' title={t('Active tunnels')} count={ctrl.activeTunnels.length} />
                        <Show when={!ctrl.activeTunnelsCollapsed}>
                            <div class='live-block-list'>
                                <For each={list(ctrl.activeTunnels)}>{(tunnel, i) =>
                                    <Collapsible open={ctrl.expandedTunnelIndex === i()} onOpenChange={open => ctrl.setTunnelDetailsOpen(i(), open)}>
                                        <div
                                            class={['active-tunnel', { 'tunnel-waiting': tunnel.state === 'waiting', 'tunnel-lost': tunnel.state === 'lost' }]}
                                            title={tunnel.tooltip}
                                        >
                                            <CollapsibleTrigger class='row-main'>
                                                <div class={['nf nf-fw tw:ms-1 tunnel-icon', {
                                                    'nf-fa-link': tunnel.state === 'live',
                                                    'nf-fa-rotate': tunnel.state === 'waiting',
                                                    'nf-fa-link_slash': tunnel.state === 'lost',
                                                }]} />
                                                <span class='tw:ms-2 tw:me-auto no-wrap item-name'>{tunnel.label}</span>
                                                <Show when={tunnel.state === 'waiting'}><span class='tunnel-state'>{t('resuming…')}</span></Show>
                                                <Show when={tunnel.state === 'lost'}><span class='tunnel-state'>{t('not restored')}</span></Show>
                                                <span class='tunnel-session no-wrap'>{tunnel.sessionName}</span>
                                            </CollapsibleTrigger>
                                            <div class='actions'>
                                                <Show when={tunnel.url}>
                                                    <RowAction icon='nf-fa-arrow_up_right_from_square' label={t('Open {url} in the browser', { url: tunnel.url })} onClick={e => ctrl.openTunnelUrl(tunnel, e)} />
                                                </Show>
                                                <Show when={tunnel.tab} fallback={
                                                    <RowAction icon='nf-fa-pen' label={t('Edit the profile tunnels')} onClick={e => ctrl.focusTunnelSession(tunnel, e)} />
                                                }>
                                                    <RowAction icon='nf-fa-terminal' label={t('Go to the session')} onClick={e => ctrl.focusTunnelSession(tunnel, e)} />
                                                </Show>
                                            </div>
                                        </div>
                                        <CollapsibleContent class='tunnel-details'><div class='no-wrap'>{tunnel.detail}</div></CollapsibleContent>
                                    </Collapsible>
                                }</For>
                            </div>
                        </Show>
                    </div>
                </BlockPanel>
                <BlockPanel id='recent'>
                    <div class='recent-profiles'>
                        <BlockHeader id='recent' title={t('Recently launched')} count={ctrl.recentProfiles.length} />
                        <Show when={!ctrl.recentProfilesCollapsed}>
                            <div class='live-block-list'>
                                <For each={ctrl.recentProfiles}>{profile =>
                                    <button type='button' class='sidebar-plus-plain recent-profile' onClick={e => ctrl.launchRecentProfile(profile, e)} title={profile.name}>
                                        <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={profile.icon ?? (profile.id ? undefined : 'nf nf-fa-arrow_right')} color={profile.color} /></div>
                                        <span class='tw:ms-2 no-wrap item-name'>{profile.name}</span>
                                    </button>
                                }</For>
                            </div>
                        </Show>
                    </div>
                </BlockPanel>
                <BlockPanel id='transfers'>
                    <SidebarPlusTransfers onToggle={() => toggleBlock('transfers')} />
                </BlockPanel>
            </Resizable>
        </div>

        <div class={['grabber', { resizing: ctrl.panelIsResizing }]} onMouseDown={e => ctrl.startResize(e)} />

        <Show keyed when={ctrl.isMenuMode ? ctrl.contextMenuGroup : null}>{group =>
            <PointContextMenu x={ctrl.contextMenuX} y={ctrl.contextMenuY} onClose={onMenuClose}>
                <MenuHeader name={group.name || t('Ungrouped')}><ProfileIcon icon={icon(group)} color={group.color} /></MenuHeader>
                {/* Reduced menu for 'ungrouped': only "move the selection here" */}
                <Show when={group.editable} fallback={<MoveSelectionHere group={group} />}>
                    <Show when={ctrl.canMoveSelectionTo(group)}>
                        <MoveSelectionHere group={group} />
                    </Show>
                    <ContextMenuItem onSelect={() => void ctrl.launchGroupSessions(group)}>
                        <MenuIcon class='nf-fa-play' />{t('Launch all sessions')}
                    </ContextMenuItem>
                    <NewEntries />
                    <ContextMenuSeparator />
                    <ContextMenuSub overlap gutter={4}>
                        <ManageTrigger />
                        <ContextMenuSubContent>
                            <RenameAndIcon />
                            <ContextMenuItem onSelect={() => void ctrl.openFolderTransfer('move')}>
                                <MenuIcon class='nf-fa-arrow_right' />{t('Move folder...')}
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => void ctrl.openFolderTransfer('copy')}>
                                <MenuIcon class='nf-fa-copy' />{t('Copy folder...')}
                            </ContextMenuItem>
                            <Show when={ctrl.showNotes}>
                                <ContextMenuItem onSelect={() => void ctrl.openNoteModal()}>
                                    <MenuIcon class='nf-fa-note_sticky' />
                                    {ctrl.hasNote(group.id) ? t('Edit the note...') : t('Add a note...')}
                                </ContextMenuItem>
                            </Show>
                            <ContextMenuItem onSelect={() => ctrl.toggleFavoriteGroupFromMenu(group)}>
                                <MenuIcon class={ctrl.isFavoriteGroup(group) ? 'nf-fa-star' : 'nf-fa-star_o'} />
                                {ctrl.isFavoriteGroup(group) ? t('Remove from favorites') : t('Add to favorites')}
                            </ContextMenuItem>
                        </ContextMenuSubContent>
                    </ContextMenuSub>
                    <ContextMenuSub overlap gutter={4}>
                        <MoreTrigger />
                        <ContextMenuSubContent>
                            <SnippetsEntry />
                            <ContextMenuItem onSelect={() => void ctrl.copyGroupStructure('secrets')}>
                                <MenuIcon class='nf-fa-copy' />{t('Copy the structure (JSON)')}
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => void ctrl.copyGroupStructure('credentials')}>
                                <MenuIcon class='nf-fa-user_shield' />{t('Copy without credentials')}
                            </ContextMenuItem>
                            <HideEntry />
                        </ContextMenuSubContent>
                    </ContextMenuSub>
                    <ContextMenuSeparator />
                    <ContextMenuItem variant='destructive' onSelect={() => void ctrl.deleteGroup(group)}>
                        <MenuIcon class='nf-fa-trash' />{t('Delete')}
                    </ContextMenuItem>
                </Show>
            </PointContextMenu>
        }</Show>

        <Show when={ctrl.contextMenuRoot && ctrl.isMenuMode}>
            <PointContextMenu x={ctrl.contextMenuX} y={ctrl.contextMenuY} onClose={onMenuClose}>
                <NewEntries />
                <ContextMenuItem onSelect={() => void ctrl.pasteGroup()}>
                    <MenuIcon class='nf-fa-paste' />{t('Paste the folder')}
                </ContextMenuItem>
                <Show when={!ctrl.filtering}>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => ctrl.toggleCollapseAllFromMenu()}>
                        <MenuIcon class={ctrl.anyGroupExpanded ? 'nf-fa-down_left_and_up_right_to_center' : 'nf-fa-up_right_and_down_left_from_center'} />
                        {ctrl.anyGroupExpanded ? t('Collapse all') : t('Expand all')}
                    </ContextMenuItem>
                </Show>
            </PointContextMenu>
        </Show>

        <Show keyed when={ctrl.isMenuMode ? ctrl.contextMenuProfile : null}>{profile =>
            <PointContextMenu x={ctrl.contextMenuX} y={ctrl.contextMenuY} onClose={onMenuClose}>
                <MenuHeader name={profile.name ?? ''}><ProfileIcon icon={profile.icon} color={profile.color} /></MenuHeader>
                <Show when={ctrl.canLaunchSelection}>
                    <ContextMenuItem onSelect={() => void ctrl.launchSelectedProfiles()}>
                        <MenuIcon class='nf-fa-play' />
                        {t('Open selected ({count})', { count: ctrl.selectedProfileIds.size })}
                    </ContextMenuItem>
                </Show>
                <ContextMenuItem onSelect={() => void ctrl.launchProfileFromMenu(profile)}>
                    <MenuIcon class='nf-fa-play' />{t('Launch the session')}
                </ContextMenuItem>
                <Show when={ctrl.contextMenuOpenTab}>
                    <ContextMenuItem onSelect={() => ctrl.goToOpenTab()}>
                        <MenuIcon class='nf-fa-arrow_up_right_from_square' />{t('Go to open tab')}
                    </ContextMenuItem>
                </Show>
                <Show when={ctrl.contextMenuTunnelSession}>
                    <ContextMenuItem onSelect={() => void ctrl.disconnectTunnelSession(profile.id)}>
                        <MenuIcon class='nf-md-power_plug_off' />{t('Disconnect')}
                    </ContextMenuItem>
                </Show>
                <ContextMenuItem onSelect={() => void ctrl.editProfile(profile)}>
                    <MenuIcon class='nf-fa-pen' />{t('Edit...')}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => void ctrl.duplicateProfile(profile)}>
                    <MenuIcon class='nf-fa-copy' />{t('Duplicate')}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuSub overlap gutter={4}>
                    <ManageTrigger />
                    <ContextMenuSubContent>
                        <RenameAndIcon />
                        <Show when={ctrl.showNotes}>
                            <ContextMenuItem onSelect={() => void ctrl.openNoteModal()}>
                                <MenuIcon class='nf-fa-note_sticky' />
                                {ctrl.hasNote(profile.id) ? t('Edit the note...') : t('Add a note...')}
                            </ContextMenuItem>
                        </Show>
                        <Show when={ctrl.showTags}>
                            <ContextMenuItem onSelect={() => void ctrl.openTagsModal()}>
                                <MenuIcon class='nf-fa-tags' />
                                {ctrl.hasTags(profile.id) ? t('Edit the tags...') : t('Add tags...')}
                            </ContextMenuItem>
                        </Show>
                        <ContextMenuItem onSelect={() => ctrl.toggleFavoriteFromMenu(profile)}>
                            <MenuIcon class={ctrl.isFavorite(profile) ? 'nf-fa-star' : 'nf-fa-star_o'} />
                            {ctrl.isFavorite(profile) ? t('Remove from favorites') : t('Add to favorites')}
                        </ContextMenuItem>
                    </ContextMenuSubContent>
                </ContextMenuSub>
                <ContextMenuSub overlap gutter={4}>
                    <MoreTrigger />
                    <ContextMenuSubContent>
                        <SnippetsEntry />
                        <Show when={ctrl.isSshProfileMenu}>
                            <ContextMenuItem onSelect={() => void ctrl.openProfileTunnels()}>
                                <MenuIcon class='nf-fa-link' />{t('Profile tunnels...')}
                            </ContextMenuItem>
                        </Show>
                        <HideEntry />
                    </ContextMenuSubContent>
                </ContextMenuSub>
                <ContextMenuSeparator />
                <ContextMenuItem variant='destructive' onSelect={() => ctrl.confirmDeleteProfile()}>
                    <MenuIcon class='nf-fa-trash' />{t('Delete')}
                </ContextMenuItem>
            </PointContextMenu>
        }</Show>

        <Show keyed when={ctrl.isWorkspaceMenuMode ? ctrl.contextMenuWorkspace : null}>{ws =>
            <PointContextMenu x={ctrl.contextMenuX} y={ctrl.contextMenuY} onClose={onMenuClose}>
                <MenuHeader name={ws.name} />
                <WorkspaceActions />
            </PointContextMenu>
        }</Show>

        <PointPopover
            open={popupTitle() !== null}
            // read again on every position check, outside any tracking scope
            x={untrack(() => ctrl.contextMenuX)}
            y={untrack(() => ctrl.contextMenuY)}
            title={popupTitle() ?? ''}
            class='sidebar-plus-popup tw:w-64'
            onClose={() => ctrl.closeContextMenu()}
        >
            <Switch>
                <Match when={ctrl.isRenameMode}>
                    <Input class={SMALL_FIELD} value={ctrl.renameValue}
                        onInput={e => { ctrl.renameValue = e.currentTarget.value }}
                        onKeyDown={e => enter(e, () => void ctrl.confirmRename(), () => ctrl.closeContextMenu())} />
                    <Button size='sm' class='tw:mt-2' onClick={() => void ctrl.confirmRename()}>{t('Rename')}</Button>
                </Match>
                <Match when={ctrl.isCreateGroupMode}>
                    <Input class={SMALL_FIELD} value={ctrl.newGroupName} placeholder={t('Folder name')}
                        onInput={e => { ctrl.newGroupName = e.currentTarget.value }}
                        onKeyDown={e => enter(e, () => void ctrl.createGroup())} />
                    <Button size='sm' class='tw:mt-2' onClick={() => void ctrl.createGroup()}>{t('Create')}</Button>
                </Match>
                <Match when={ctrl.isCreateProfileMode}>
                    <div class='create-profile-list'>
                        <For each={ctrl.profileTemplates}>{e => <TemplateItem entry={e} />}</For>
                        <Show when={ctrl.builtinProfileTemplates.length}>
                            <Collapsible open={ctrl.builtinTemplatesExpanded} onOpenChange={open => { ctrl.builtinTemplatesExpanded = open }}>
                                <CollapsibleTrigger class='create-profile-item'>
                                    <i class='nf nf-fw nf-fa-terminal tw:me-2' />
                                    <span class='tw:flex-1 tw:text-start'>{t('Local session')}</span>
                                    <CollapsibleChevron />
                                </CollapsibleTrigger>
                                <CollapsibleContent class='create-profile-sublist'>
                                    <For each={ctrl.builtinProfileTemplates}>{e => <TemplateItem entry={e} />}</For>
                                </CollapsibleContent>
                            </Collapsible>
                        </Show>
                    </div>
                </Match>
                <Match when={ctrl.isCreateWorkspaceMode}>
                    <Input class={SMALL_FIELD} value={ctrl.newWorkspaceName} placeholder={t('Workspace name')}
                        onInput={e => { ctrl.newWorkspaceName = e.currentTarget.value }}
                        onKeyDown={e => enter(e, () => void ctrl.createWorkspace())} />
                    <div class='tw:mt-2 tw:flex tw:flex-wrap tw:gap-1'>
                        <Button size='sm' onClick={() => void ctrl.createWorkspace()}>{t('Create')}</Button>
                        <Button variant='secondary' size='sm' onClick={() => void ctrl.importWorkspaceFromClipboard()}>{t('Import from the clipboard')}</Button>
                    </div>
                </Match>
                <Match when={ctrl.isRenameWorkspaceMode && ctrl.contextMenuWorkspace}>
                    <Input class={SMALL_FIELD} value={ctrl.renameWorkspaceValue}
                        onInput={e => { ctrl.renameWorkspaceValue = e.currentTarget.value }}
                        onKeyDown={e => enter(e, () => void ctrl.confirmRenameWorkspace(), () => ctrl.closeContextMenu())} />
                    <Button size='sm' class='tw:mt-2' onClick={() => void ctrl.confirmRenameWorkspace()}>{t('Rename')}</Button>
                </Match>
                <Match when={ctrl.isWorkspaceColorMode ? ctrl.contextMenuWorkspace : null}>{ws => <>
                    <div class='color-picker-grid'>
                        <For each={ctrl.workspaceColors}>{c =>
                            <button type='button' class={['color-picker-item', { active: ws().color === c.value }]} style={{ 'background-color': c.value }}
                                aria-pressed={ws().color === c.value ? 'true' : 'false'} onClick={() => void ctrl.applyWorkspaceColor(c.value)} title={c.name} aria-label={c.name} />
                        }</For>
                    </div>
                    <Show when={ws().color}>
                        <Button variant='ghost' size='sm' onClick={() => void ctrl.clearWorkspaceColor()}>{t('Remove the color')}</Button>
                    </Show>
                </>}</Match>
            </Switch>
        </PointPopover>

        <ConfirmDialog
            open={!!profileToDelete()}
            onClose={() => ctrl.closeContextMenu()}
            destructive
            title={t('Delete the profile')}
            description={(profileToDelete(), t('Delete "{name}"? This action is irreversible.', { name: deletedProfileName }))}
            confirmLabel={t('Delete')}
            onConfirm={() => {
                const profile = ctrl.contextMenuProfile
                return profile ? ctrl.deleteProfile(profile) : undefined
            }}
        />

        <ConfirmDialog
            open={!!workspaceToDelete()}
            onClose={() => ctrl.closeContextMenu()}
            destructive
            title={t('Delete the workspace')}
            description={(workspaceToDelete(), t('Delete "{name}"? Hidden profiles and folders become visible everywhere else. This action is irreversible.', { name: deletedWorkspaceName }))}
            confirmLabel={t('Delete')}
            onConfirm={() => ctrl.deleteWorkspace()}
        />
    </div>
    </>
}
