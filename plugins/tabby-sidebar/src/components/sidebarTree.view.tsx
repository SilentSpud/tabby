import { createEffect, createSignal, For, Match, onCleanup, Show, Switch, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    AppChromeService, Badge, Button, Collapsible, CollapsibleChevron, CollapsibleContent, CollapsibleTrigger, ConfirmDialog,
    ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent,
    ContextMenuSubTrigger, Dropdown, Input, PointContextMenu, PointPopover, Resizable, ResizableHandle, ResizablePanel, createResizableController, Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel, cn, dragState, draggable, dropList, useInjector, useSubscription, useTranslate, TranslateService,
    type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
} from 'tabby-core'
import { SidebarPlusTreeComponent } from './sidebarTree.component'
import { configuredTunnelCount } from './tree/activeSessions'
import * as act from './tree/menuActions'
import type { MenuMode, ProfileTemplate } from './tree/contextMenu'
import { copyGroupStructure, pasteGroup } from './tree/shareActions'
import { openFolderTransfer } from './tree/folderTransfer'
import { openSnippetsModal } from './tree/snippetActions'
import { ProfileIcon } from './profileIcon'
import { dragPreview } from './dragDrop'
import { SidebarPlusTransfers, setTransfersCollapsed, transfersCollapsed } from './transfers.component.tsx'
import { SidebarPlusTransfersService } from '../transfersRegistry.service'
import './sidebarTree.component.css'

type Group = PartialProfileGroup<ProfileGroup> & { collapsed?: boolean, children?: Group[], profiles?: PartialProfile<Profile>[] }

/** Drag groups of tabby-core's dnd: folders exchange with folders, profiles with profile lists (cdkDropListConnectedTo). */
const GROUPS_DND = 'sidebar-plus-groups'
const PROFILES_DND = 'sidebar-plus-profiles'

/** Hover delays of the collapsed rail: a pointer passing by opens nothing, a short slip outside closes nothing */
const PEEK_OPEN_MS = 150
const PEEK_CLOSE_MS = 300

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
 * The sidebar (was `sidebarTree.component.pug`). The state is in the
 * models `SidebarPlusTreeComponent` builds; the view reads their fields
 * and runs the actions of `tree/`.
 */
export function SidebarTreeView (props: SidebarTreeViewProps): JSX.Element {
    const injector = useInjector()
    const ctrl = injector.instantiate(SidebarPlusTreeComponent)
    const t = useTranslate()
    props.api?.(ctrl)
    // The controller translates with `instant()`: re-read it when the language changes
    useSubscription(injector.get(TranslateService).onLangChange, () => ctrl.onLanguageChanged())

    const px = (n: number) => `${n}px`

    // Angular lifecycle
    void ctrl.ngOnInit()
    onCleanup(() => ctrl.ngOnDestroy())

    // The top left corner: while the sidebar leaves room for the macOS
    // traffic lights itself, the tab bar drops its own inset (was a
    // `body:has(...)` CSS rule).
    const chrome = injector.get(AppChromeService)
    createEffect(() => ctrl.settings.macInset && !ctrl.layout.hidden, owns => {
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
        if (ctrl.tracksPointer) {
            ctrl.onMouseMove(e)
        }
    }
    const onUp = () => {
        if (ctrl.tracksPointer) {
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
        disabled: () => !group.editable || ctrl.tree.filtering,
        previewClass: 'sidebar-plus-drag-preview',
        preview: () => dragPreview('group-drag-preview', icon(group), group.color, groupName(group)),
        onDragStart: () => ctrl.drag.groupDragStarted(group as any),
        onDragEnd: () => ctrl.drag.groupDragEnded(),
    })

    const groupList = (data: () => Group[], parent: () => string|null) => dropList({
        group: GROUPS_DND,
        data,
        onDrop: e => void ctrl.drop.onGroupDrop(e, parent()),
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
    const expanded = () => allGroups().filter(g => !ctrl.tree.isCollapsed(g)).map(groupValue)
    const onExpandedChange = (next: string[]) => {
        const open = new Set(next)
        for (const g of allGroups()) {
            if (open.has(groupValue(g)) === untrack(() => ctrl.tree.isCollapsed(g))) {
                ctrl.toggleGroupCollapse(g)
            }
        }
    }
    // Enter on a profile opens it as a double click does; a click only selects
    const onAction = (value: string, details: { source: string, event?: Event }) => {
        if (details.source !== 'keyboard' || !value.startsWith('p:')) {
            return
        }
        const [groupId, profileId] = JSON.parse(value.slice(2)) as [string, string]
        const profile = allGroups().find(g => g.id === groupId)?.profiles?.find(p => p.id === profileId)
        if (profile) {
            void ctrl.openProfile(profile, details.event as KeyboardEvent|undefined)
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
        const status = () => ctrl.sessions.statusOf(profile)
        return <TreeItem value={profileValue(group, profile)} label={profile.name ?? ''}><TreeItemLabel
            class={cn('tree-item', {
                selected: ctrl.selection.isSelected(profile),
                'keyboard-active': ctrl.tree.isHighlighted(group, profile),
                'drag-hidden': ctrl.drag.isHiddenWhileDragging(profile),
            })}
            ref={draggable({
                data: profile,
                disabled: () => ctrl.tree.filtering,
                previewClass: 'sidebar-plus-drag-preview',
                preview: () => dragPreview(
                    'profile-drag-preview', profile.icon, profile.color, profile.name ?? '',
                    ctrl.selection.size > 1 && ctrl.selection.isSelected(profile) ? ctrl.selection.size - 1 : undefined,
                ),
                onDragStart: () => ctrl.drag.profileDragStarted(profile),
                onDragEnd: () => ctrl.drag.profileDragEnded(),
            })}
            data-profile-row='1'
            data-profile-id={profile.id}
            onClick={e => ctrl.selection.click(profile, group, e)}
            onDblClick={e => void ctrl.openProfile(profile, e)}
            onContextMenu={e => act.openProfileMenu(ctrl, e, profile)}
            style={{ 'padding-left': px((rowProps.depth + 2) * ctrl.settings.indentStep) }}
        >
            <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={profile.icon} color={profile.color} /></div>
            <span
                class={['status-dot', 'tw:ms-1', { 'status-dot-connected': status() === 'connected', 'status-dot-error': status() === 'error' }]}
                title={status() === 'connected' ? t('Connected') : status() === 'error' ? t('Disconnected') : t('No session')}
            />
            <span class='tw:ms-2 no-wrap item-name' title={profile.name}>{profile.name}</span>
            <Show when={ctrl.annotations.tagPills().get(profile.id ?? '')}>{pills =>
                <div class='profile-tags tw:ms-1'>
                    <For each={pills()} keyed={pill => pill.text}>{pill =>
                        <Badge variant='outline' class='profile-tag' title={pill().text} style={{ '--sidebar-plus-tag-hue': String(pill().hue) }}>{pill().text}</Badge>
                    }</For>
                </div>
            }</Show>
            <Show when={ctrl.workspaces.isFavorite(profile)}><div class='nf nf-fw nf-fa-star tw:ms-1 favorite-badge' /></Show>
            <Show when={ctrl.annotations.hasNote(profile.id)}>
                <div class='nf nf-fw nf-fa-note_sticky tw:ms-1 note-badge' title={ctrl.annotations.noteFor(profile.id)} />
            </Show>
            <Show when={ctrl.sessions.tunnelCount(profile)}>
                <Badge variant='outline' class='tunnel-badge tw:ms-1' title={t('{count} tunnel(s) mounted on this session', { count: ctrl.sessions.tunnelCount(profile) })}>
                    <span class='nf nf-fa-link' />
                </Badge>
            </Show>
            <Show when={!ctrl.sessions.tunnelCount(profile) && configuredTunnelCount(profile)}>
                <Badge variant='outline' class='tunnel-badge tunnel-badge-idle tw:ms-1' title={t('{count} tunnel(s) configured: mounted when the session launches', { count: configuredTunnelCount(profile) })}>
                    <span class='nf nf-fa-link' />
                </Badge>
            </Show>
            {/* Out of the tab order: the tree's arrow keys own focus, Enter launches */}
            <div class='actions'>
                <RowAction
                    icon={ctrl.workspaces.isFavorite(profile) ? 'nf-fa-star' : 'nf-fa-star_o'}
                    label={ctrl.workspaces.isFavorite(profile) ? t('Remove from favorites') : t('Add to favorites')}
                    tabIndex={-1}
                    onClick={e => act.toggleFavorite(ctrl, profile, e)}
                />
                <RowAction icon='nf-fa-play' label={t('Launch the session')} tabIndex={-1} onClick={() => void ctrl.launchProfile(profile)} />
            </div>
        </TreeItemLabel></TreeItem>
    }

    /** `ng-template#recursiveGroup` */
    function GroupNode (nodeProps: { group: Group, depth: number }): JSX.Element {
        const group = nodeProps.group
        const depth = nodeProps.depth
        return <TreeItem value={groupValue(group)} label={groupName(group)}>
            <TreeItemLabel
                class={cn('tree-item', { 'sidebar-plus-nest-target': ctrl.drag.isNestTarget(group as any) })}
                data-group-id={group.id}
                onContextMenu={e => act.openGroupMenu(ctrl, e, group)}
                style={{ 'padding-left': px(depth * ctrl.settings.indentStep) }}
            >
                <TreeItemIndicator class='fw-20' />
                <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={icon(group)} color={group.color} /></div>
                <span class='tw:ms-2 tw:me-auto item-name' title={group.name}>{groupName(group)}</span>
                <Show when={ctrl.workspaces.isFavoriteGroup(group)}><div class='nf nf-fw nf-fa-star tw:ms-1 favorite-badge' /></Show>
                <Show when={ctrl.annotations.hasNote(group.id)}>
                    <div class='nf nf-fw nf-fa-note_sticky tw:ms-1 note-badge' title={ctrl.annotations.noteFor(group.id)} />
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
                    onDrop: e => void ctrl.drop.onProfileDrop(e, group),
                    onEnter: () => ctrl.drag.listEntered(group as any),
                    onExit: () => ctrl.drag.listExited(group as any),
                    overClass: 'cdk-drop-list-dragging-over',
                })}
            >
                <For each={ctrl.tree.profilesOf(group)}>{profile =>
                    <ProfileRow profile={profile} group={group} depth={depth} />
                }</For>
            </div>
            <div
                id={`groups-${group.id}`}
                class={dndClasses(GROUPS_DND)}
                ref={groupList(() => group.children ?? [], () => group.id)}
            >
                <For each={ctrl.tree.childrenOf(group)}>{child =>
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
        if (ctrl.menu.is('menu') || ctrl.menu.is('workspaceMenu')) {
            ctrl.menu.close()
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
        <ContextMenuItem onSelect={() => void act.moveSelectionHere(ctrl, p.group)}>
            <MenuIcon class='nf-fa-arrow_right_to_bracket' />
            {t('Move the selection here ({count})', { count: ctrl.selection.size })}
        </ContextMenuItem>

    const TemplateItem = (p: { entry: ProfileTemplate }): JSX.Element =>
        <button type='button' class='sidebar-plus-plain create-profile-item' onClick={() => void act.pickProfileTemplate(ctrl, p.entry)}>
            <ProfileIcon class='tw:me-2' icon={p.entry.template.icon} />
            <span>{p.entry.template.name}</span>
        </button>

    const NewEntries = (): JSX.Element => <>
        <ContextMenuItem onSelect={() => ctrl.menu.prompt('createGroup')}>
            <MenuIcon class='nf-fa-folder_plus' />{t('New folder...')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void act.openCreateProfilePicker(ctrl)}>
            <MenuIcon class='nf-fa-plus' />{t('New profile...')}
        </ContextMenuItem>
    </>

    const RenameAndIcon = (): JSX.Element => <>
        <ContextMenuItem onSelect={() => act.openRename(ctrl)}>
            <MenuIcon class='nf-fa-i_cursor' />{t('Rename...')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void act.openIconPicker(ctrl)}>
            <MenuIcon class='nf-fa-icons' />{t('Change the icon...')}
        </ContextMenuItem>
    </>

    const ManageTrigger = (): JSX.Element =>
        <ContextMenuSubTrigger><MenuIcon class='nf-fa-sliders' />{t('Manage')}</ContextMenuSubTrigger>

    const MoreTrigger = (): JSX.Element =>
        <ContextMenuSubTrigger><MenuIcon class='nf-fa-ellipsis' />{t('More')}</ContextMenuSubTrigger>

    const SnippetsEntry = (): JSX.Element => <Show when={ctrl.settings.showSnippets}>
        <ContextMenuItem onSelect={() => void openSnippetsModal(ctrl)}>
            <MenuIcon class='nf-fa-terminal' />Snippets...
        </ContextMenuItem>
    </Show>

    const HideEntry = (): JSX.Element => <Show when={ctrl.workspaces.active()}>
        <ContextMenuItem onSelect={() => void act.hideInWorkspace(ctrl)}>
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
            <ContextMenuItem onSelect={run(() => act.openRenameWorkspace(ctrl))}>
                <MenuIcon class='nf-fa-i_cursor' />{t('Rename...')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={run(() => act.openIconPicker(ctrl))}>
                <MenuIcon class='nf-fa-icons' />{t('Icon...')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={run(() => ctrl.menu.mode.set('workspaceColor'))}>
                <MenuIcon class='nf-fa-palette' />{t('Color...')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={run(() => act.copyWorkspace(ctrl))}>
                <MenuIcon class='nf-fa-copy' />{t('Copy (JSON)')}
            </ContextMenuItem>
            <ContextMenuItem variant='destructive' onSelect={run(() => ctrl.menu.mode.set('confirmDeleteWorkspace'))}>
                <MenuIcon class='nf-fa-trash' />{t('Delete')}
            </ContextMenuItem>
        </>
    }

    // Kobalte gives focus back to the bar as the menu closes, and focus leaving a popup an item just opened closes it
    const keepFocusForPopup = {
        onCloseAutoFocus: (e: Event) => {
            if (!ctrl.menu.is('menu')) {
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

    const is = (mode: MenuMode) => ctrl.menu.is(mode)

    /** The form popup of the current mode, if any; they share one popover where the menu was */
    const popupTitle = (): string|null => {
        if (is('rename')) {
            return t('Rename')
        }
        if (is('createGroup')) {
            return t('New folder')
        }
        if (is('createProfile')) {
            return t('New Profile')
        }
        if (is('createWorkspace')) {
            return t('New workspace')
        }
        if (is('renameWorkspace') && ctrl.menu.workspace()) {
            return t('Rename the workspace')
        }
        if (is('workspaceColor') && ctrl.menu.workspace()) {
            return t('Workspace color')
        }
        return null
    }

    // Kept through the dialogs' closing animation, when the controller has already let go of the target
    let deletedProfileName = ''
    const profileToDelete = () => {
        const profile = is('confirmDeleteProfile') ? ctrl.menu.profile() : null
        if (profile) {
            deletedProfileName = profile.name ?? ''
        }
        return profile
    }
    let deletedWorkspaceName = ''
    const workspaceToDelete = () => {
        const workspace = is('confirmDeleteWorkspace') ? ctrl.menu.workspace() : null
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
            shown: () => !!(ctrl.settings.showActiveSessions && (ctrl.sessions.activeSessions().length || ctrl.sessions.tunnelSessionRows().length)),
            collapsed: () => ctrl.sessions.sessionsCollapsed(),
            toggle: () => ctrl.sessions.toggleSessions(),
        },
        tunnels: {
            shown: () => !!(ctrl.settings.showTunnels && ctrl.sessions.activeTunnels().length),
            collapsed: () => ctrl.sessions.tunnelsCollapsed(),
            toggle: () => ctrl.sessions.toggleTunnels(),
        },
        recent: {
            shown: () => !!(ctrl.settings.showRecentProfiles && ctrl.recentProfiles.length),
            collapsed: () => ctrl.recent.collapsed(),
            toggle: () => ctrl.recent.toggle(),
        },
        transfers: {
            shown: () => !!(ctrl.settings.showTransfers && transfers.entries.length),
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
        const shown = blockOrder.filter(id => untrack(() => blocks[id].shown()))
        const height = panelGroup?.clientHeight ?? 0
        shown.forEach((id, i) => {
            const collapsed = panels.isCollapsed(panelId(id))
            if (collapsed !== untrack(() => blocks[id].collapsed())) {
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
        const shown = blockOrder.filter(b => untrack(() => blocks[b].shown()))
        const sizes = shown.map(b => untrack(() => blocks[b].collapsed()) ? header : savedSizes[b] ?? BLOCK_DEFAULT_PX)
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
                defaultSize={untrack(() => blocks[p.id].collapsed()) ? BLOCK_HEADER : blockSize(p.id)}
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

    // Collapsed: the rail lists every profile as a large icon, and hovering it shows the whole tree over the tabs
    const railProfiles = () => {
        const seen = new Set<string>()
        return allGroups().flatMap(g => g.profiles ?? []).filter(p => p.id && !seen.has(p.id) && seen.add(p.id))
    }
    let rail: HTMLDivElement|undefined
    const [peek, setPeek] = createSignal<{ top: number, left: number, height: number }|null>(null)
    let peekTimer: ReturnType<typeof setTimeout>|undefined
    const schedulePeek = (open: boolean) => {
        clearTimeout(peekTimer)
        peekTimer = setTimeout(() => {
            if (!open) {
                // A menu or dialog opened from the tree sits outside it: leaving for it keeps the tree
                if (document.querySelector('[role="menu"], [role="dialog"]')) {
                    schedulePeek(false)
                } else {
                    setPeek(null)
                }
            } else if (rail && ctrl.layout.collapsed) {
                const box = rail.getBoundingClientRect()
                setPeek({ top: box.top, left: box.right, height: box.height })
            }
        }, open ? PEEK_OPEN_MS : PEEK_CLOSE_MS)
    }
    onCleanup(() => clearTimeout(peekTimer))
    createEffect(() => ctrl.layout.collapsed, collapsed => {
        if (!collapsed) {
            clearTimeout(peekTimer)
            setPeek(null)
        }
    })

    const collapseButton = () => <Button variant='ghost' size='sm' class='filter-bar-toggle sidebar-plus-collapse' onClick={() => ctrl.layout.setMode('collapsed')} title={t('Collapse the sidebar')} aria-label={t('Collapse the sidebar')}>
        <div class='nf nf-fw nf-fa-angles_left' />
    </Button>

    return <>
    <Show when={ctrl.layout.collapsed}>
        <div
            ref={el => { rail = el }}
            class={['sidebar-plus-rail', { 'sidebar-plus-mac-inset': ctrl.settings.macInset }]}
            onMouseEnter={() => schedulePeek(true)}
            onMouseLeave={() => schedulePeek(false)}
        >
            <button type='button' class='sidebar-plus-plain sidebar-plus-rail-button sidebar-plus-rail-expand' onClick={() => ctrl.layout.setMode('shown')} title={t('Expand the sidebar')} aria-label={t('Expand the sidebar')}>
                <div class='nf nf-fw nf-fa-angles_right' />
            </button>
            <button type='button' class='sidebar-plus-plain sidebar-plus-rail-button sidebar-plus-rail-hide' onClick={() => ctrl.layout.setMode('hidden')} title={t('Hide the sidebar')} aria-label={t('Hide the sidebar')}>
                <div class='nf nf-fw nf-fa-eye_slash' />
            </button>
            <div class='sidebar-plus-rail-profiles'>
                <For each={railProfiles()}>{profile =>
                    <button
                        type='button'
                        class='sidebar-plus-plain sidebar-plus-rail-profile'
                        data-profile-id={profile.id}
                        title={profile.name}
                        aria-label={profile.name}
                        onClick={() => void ctrl.launchProfile(profile)}
                        onContextMenu={e => act.openProfileMenu(ctrl, e, profile)}
                    >
                        <Show when={profile.icon} fallback={<span class='sidebar-plus-rail-initial' style={{ color: profile.color ?? undefined }}>{[...profile.name?.trim() ?? ''][0]?.toUpperCase() ?? '?'}</span>}>
                            <ProfileIcon icon={profile.icon} color={profile.color} />
                        </Show>
                        <Show when={ctrl.sessions.statusOf(profile)}>{status =>
                            <span class={['status-dot sidebar-plus-rail-status', { 'status-dot-connected': status() === 'connected', 'status-dot-error': status() === 'error' }]} />
                        }</Show>
                    </button>
                }</For>
            </div>
        </div>
    </Show>
    <div
        class={['sidebar-plus-tree-host', {
            'sidebar-plus-compact-rows': ctrl.settings.compactRows,
            'sidebar-plus-wrap-names': ctrl.settings.wrapNames,
            'sidebar-plus-wrap-unlimited': ctrl.settings.wrapNamesUnlimited,
            'sidebar-plus-mac-inset': ctrl.settings.macInset,
            'sidebar-plus-peek': !!peek(),
        }]}
        hidden={ctrl.layout.hidden && !peek() ? true : undefined}
        style={peek() ? {
            width: px(ctrl.layout.width()),
            top: px(peek()!.top),
            left: px(peek()!.left),
            height: px(peek()!.height),
        } : { width: px(ctrl.layout.width()) }}
        onMouseEnter={() => peek() && schedulePeek(true)}
        onMouseLeave={() => peek() && schedulePeek(false)}
    >
        <div class='tw:p-2 sidebar-plus-content tw:flex tw:flex-col'>

            <Show when={ctrl.settings.showActiveToggle || (ctrl.settings.showWorkspaces && ctrl.settings.workspaceSelectorMode === 'tabs')}>
                <div class='workspace-bar tw:flex tw:items-center tw:flex-wrap'>
                    <Show when={ctrl.settings.showActiveToggle}>
                        <button type='button' class={['sidebar-plus-plain workspace-tab workspace-tab-active-only', { active: ctrl.workspaces.activeOnly() }]} aria-pressed={ctrl.workspaces.activeOnly() ? 'true' : 'false'} onClick={() => ctrl.toggleActiveOnly()} title={t('Only the profiles with an open tab')}>
                            <div class='nf nf-fw nf-fa-plug tw:me-1' />
                            <span>{t('Active')}</span>
                        </button>
                    </Show>
                    <Show when={ctrl.settings.showWorkspaces && ctrl.settings.workspaceSelectorMode === 'tabs'}>
                        <button type='button' class={['sidebar-plus-plain workspace-tab', { active: ctrl.workspaces.activeId() === 'all' }]} aria-pressed={ctrl.workspaces.activeId() === 'all' ? 'true' : 'false'} onClick={() => act.selectWorkspace(ctrl, 'all')}>{t('All')}</button>
                        <For each={ctrl.workspaces.rows()} keyed={ws => ws.id}>{ws =>
                            <button
                                type='button'
                                class={['sidebar-plus-plain workspace-tab', { active: ctrl.workspaces.activeId() === ws().id }]}
                                aria-pressed={ctrl.workspaces.activeId() === ws().id ? 'true' : 'false'}
                                onClick={() => act.selectWorkspace(ctrl, ws().id)}
                                onContextMenu={e => act.openWorkspaceMenu(ctrl, e, ws())}
                                title={ws().name}
                            >
                                <Show when={ws().icon}><ProfileIcon class='tw:me-1' icon={ws().icon} /></Show>
                                <span>{ws().name}</span>
                                <Show when={ws().color}><div class='workspace-color-dot' style={{ 'background-color': ws().color }} /></Show>
                            </button>
                        }</For>
                        <button type='button' class='sidebar-plus-plain workspace-tab workspace-tab-add' onClick={e => act.openCreateWorkspace(ctrl, e)} title={t('New workspace')} aria-label={t('New workspace')}>
                            <div class='nf nf-fw nf-fa-plus' />
                        </button>
                    </Show>
                </div>
            </Show>

            <Show when={ctrl.settings.showWorkspaces && ctrl.settings.workspaceSelectorMode === 'dropdown'}>
                <Dropdown open={ctrl.menu.switcherOpen()} onOpenChange={open => ctrl.menu.switcherOpen.set(open)}>
                    <Dropdown.Toggle
                        class='sidebar-plus-plain workspace-bar-compact tw:flex tw:items-center'
                        ref={el => { switcherBar = el }}
                        title={ctrl.workspaces.active()?.name ?? t('All')}
                    >
                        <Show when={ctrl.workspaces.active()?.icon}><ProfileIcon class='tw:me-1' icon={ctrl.workspaces.active()?.icon} /></Show>
                        <span class='tw:me-auto no-wrap'>{ctrl.workspaces.active()?.name ?? t('All')}</span>
                        <Show when={ctrl.workspaces.active()?.color}>
                            <div class='workspace-color-dot' style={{ 'background-color': ctrl.workspaces.active()?.color }} />
                        </Show>
                        <div class='nf nf-fw nf-fa-chevron_down tw:ms-1' />
                    </Dropdown.Toggle>
                    <Dropdown.Menu class='workspace-switcher-menu' {...keepFocusForPopup}>
                        <Dropdown.Item active={ctrl.workspaces.activeId() === 'all'} onSelect={() => act.selectWorkspace(ctrl, 'all')}>{t('All')}</Dropdown.Item>
                        <For each={ctrl.workspaces.rows()} keyed={ws => ws.id}>{ws =>
                            <Dropdown.Item active={ctrl.workspaces.activeId() === ws().id} onSelect={() => act.selectWorkspace(ctrl, ws().id)} title={ws().name} textValue={ws().name}>
                                <Show when={ws().icon}><ProfileIcon icon={ws().icon} /></Show>
                                <span class='tw:me-auto no-wrap'>{ws().name}</span>
                                <Show when={ws().color}><div class='workspace-color-dot' style={{ 'background-color': ws().color }} /></Show>
                            </Dropdown.Item>
                        }</For>
                        <Dropdown.Divider />
                        <Dropdown.Item onSelect={() => act.openCreateWorkspace(ctrl, switcherAnchor())}>
                            <MenuIcon class='nf-fa-plus' />{t('New workspace...')}
                        </Dropdown.Item>
                        <Show when={ctrl.workspaces.rows().length}>
                            <ContextMenuSub overlap gutter={4}>
                                <ManageTrigger />
                                <ContextMenuSubContent>
                                    <For each={ctrl.workspaces.rows()} keyed={ws => ws.id}>{ws =>
                                        <ContextMenuSub overlap gutter={4}>
                                            <ContextMenuSubTrigger textValue={ws().name}>
                                                <Show when={ws().icon} fallback={<MenuIcon class='nf-fa-layer_group' />}><ProfileIcon icon={ws().icon} /></Show>
                                                <span class='tw:truncate'>{ws().name}</span>
                                            </ContextMenuSubTrigger>
                                            <ContextMenuSubContent>
                                                <WorkspaceActions target={() => act.targetWorkspace(ctrl, ws(), switcherAnchor())} />
                                            </ContextMenuSubContent>
                                        </ContextMenuSub>
                                    }</For>
                                </ContextMenuSubContent>
                            </ContextMenuSub>
                        </Show>
                    </Dropdown.Menu>
                </Dropdown>
            </Show>

            <Show when={ctrl.settings.showFilter}>
                <div class='tw:flex tw:items-center tw:gap-1 tw:mb-1'>
                    <Input
                        ref={el => { ctrl.tree.filterInput = el }}
                        class={cn(SMALL_FIELD, 'sidebar-plus-filter')}
                        value={ctrl.tree.filter()}
                        placeholder={t('Filter (Ctrl+F)')}
                        onInput={e => void ctrl.tree.setFilter(e.currentTarget.value)}
                        onKeyDown={e => {
                            ctrl.tree.onFilterKeydown(e)
                            if (e.key === 'Escape') {
                                ctrl.tree.clearFilter()
                            }
                        }}
                    />
                    <Show when={ctrl.workspaces.active()}>
                        <Button variant='ghost' size='sm' class={cn('filter-bar-toggle', ctrl.workspaces.hiddenPanel() && 'active')} onClick={() => ctrl.workspaces.hiddenPanel.set(!ctrl.workspaces.hiddenPanel.peek())} title={t('Hidden items in this workspace')}>
                            <div class='nf nf-fw nf-fa-eye_slash' />
                        </Button>
                    </Show>
                    <Button variant='ghost' size='sm' class='filter-bar-toggle' disabled={ctrl.tree.filtering} onClick={() => ctrl.toggleCollapseAll()} title={ctrl.tree.anyGroupExpanded ? t('Collapse all') : t('Expand all')}>
                        <div class={['nf nf-fw ', ctrl.tree.anyGroupExpanded ? 'nf-fa-down_left_and_up_right_to_center' : 'nf-fa-up_right_and_down_left_from_center']} />
                    </Button>
                    {collapseButton()}
                </div>
            </Show>
            <Show when={!ctrl.settings.showFilter}>
                <div class='tw:flex tw:justify-end tw:mb-1'>{collapseButton()}</div>
            </Show>

            <Show when={(ctrl.selection.active || ctrl.selection.notice())}>
                <div class='selection-bar'>
                    <Show when={ctrl.selection.notice()} fallback={<>
                        <div class='tw:flex tw:items-center'>
                            <span class='tw:me-auto'>{t('{count, plural, one {# profile selected} other {# profiles selected}}', { count: ctrl.selection.size })}</span>
                            <Button variant='ghost' size='icon-sm' class='selection-clear' onClick={() => ctrl.selection.clear()} title={t('Clear the selection')} aria-label={t('Clear the selection')}>
                                <div class='nf nf-fw nf-fa-xmark' />
                            </Button>
                        </div>
                        <div class='selection-hint'>{t('Drag the selection, or right-click the destination folder')}</div>
                    </>}>
                        <div class='tw:flex tw:items-center'>
                            <div class='nf nf-fw nf-fa-check tw:me-2' />
                            <span class='tw:me-auto'>{ctrl.selection.notice()}</span>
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
            <Show when={ctrl.workspaces.hiddenPanel()}>
                <div class='hidden-items-panel'>
                    <Show when={!ctrl.workspaces.hiddenGroups().length && !ctrl.workspaces.hiddenProfiles().length}>
                        <div class='tw:text-muted-foreground tw:text-sm'>{t('No hidden items in this workspace.')}</div>
                    </Show>
                    <For each={ctrl.workspaces.hiddenGroups()}>{g =>
                        <div class='hidden-item'>
                            <ProfileIcon class='tw:me-2' icon={icon(g)} color={g.color} />
                            <span class='tw:me-auto no-wrap'>{g.name || t('Ungrouped')}</span>
                            <RowAction icon='nf-fa-eye' label={t('Show again')} onClick={() => void ctrl.workspaces.restoreGroup(g)} />
                        </div>
                    }</For>
                    <For each={ctrl.workspaces.hiddenProfiles()}>{p =>
                        <div class='hidden-item'>
                            <ProfileIcon class='tw:me-2' icon={p.icon} color={p.color} />
                            <span class='tw:me-auto no-wrap'>{p.name}</span>
                            <RowAction icon='nf-fa-eye' label={t('Show again')} onClick={() => void ctrl.workspaces.restoreProfile(p)} />
                        </div>
                    }</For>
                </div>
            </Show>

            <Show when={!ctrl.workspaces.hiddenPanel()}>
                <div
                    class='sidebar-plus-tree tw:h-full'
                    ref={el => { ctrl.tree.scroller = el }}
                    onContextMenu={e => act.openRootMenu(ctrl, e)}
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
                            <For each={ctrl.rootGroups as Group[]}>{group =>
                                <div class='root-group' ref={groupDraggable(group)}>
                                    <GroupNode group={group} depth={0} />
                                </div>
                            }</For>
                        </Tree>
                        <Show when={ctrl.workspaces.narrowedToOpen() && !ctrl.rootGroups.length}>
                            <div class='tw:text-muted-foreground tw:text-sm tw:px-2'>{t('No open session in this view.')}</div>
                        </Show>
                    </div>
                </div>
            </Show>

            </ResizablePanel>

            {/* Under the tree: what is open or was just opened, rather than what can be opened */}
                <BlockPanel id='sessions'>
                    <div class='active-sessions'>
                        <BlockHeader id='sessions' title={t('Active sessions')} count={ctrl.sessions.activeSessions().length + ctrl.sessions.tunnelSessionRows().length} />
                        <Show when={!ctrl.sessions.sessionsCollapsed()}>
                            <div class='active-sessions-list live-block-list'>
                                <For each={ctrl.sessions.tunnelSessionRows()}>{row =>
                                    <div class='active-session tunnels-only-session' title={row.tooltip}>
                                        <button type='button' class='sidebar-plus-plain row-main' onClick={e => ctrl.sessions.openTunnelSessionTunnels(row, e)}>
                                            <span class={['status-dot tw:ms-1', { 'status-dot-connected': row.connected }]} />
                                            <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={row.icon} color={row.color} /></div>
                                            <span class='tw:ms-2 tw:me-auto no-wrap item-name'>{row.name}</span>
                                            <span class='session-uptime no-wrap'>
                                                <div class='nf nf-fw nf-fa-link tw:me-1' />{row.forwardCount}
                                            </span>
                                        </button>
                                        <div class='actions'>
                                            <RowAction icon='nf-md-power_plug_off' label={t('Disconnect')} onClick={e => void act.disconnectTunnelSession(ctrl, row.profileId, e)} />
                                        </div>
                                    </div>
                                }</For>
                                <For each={ctrl.sessions.activeSessions()}>{session =>
                                    <button
                                        type='button'
                                        class={['sidebar-plus-plain active-session', { focused: session.focused }]}
                                        onClick={e => ctrl.sessions.focusSession(session, e)}
                                        onMouseEnter={() => ctrl.sessions.onSessionHover(session, true)}
                                        onMouseLeave={() => ctrl.sessions.onSessionHover(session, false)}
                                        title={ctrl.sessions.sessionTooltip(session)}
                                    >
                                        <span class={['status-dot tw:ms-1', ctrl.sessions.sessionDotClass(session)]} />
                                        <div class='fw-20'><ProfileIcon class='tw:ms-1' icon={session.icon} color={session.color} /></div>
                                        <span class='tw:ms-2 tw:me-auto no-wrap item-name'>{session.name}</span>
                                        <span class='session-uptime no-wrap'>{ctrl.sessions.sessionUptime(session)}</span>
                                    </button>
                                }</For>
                            </div>
                        </Show>
                    </div>
                </BlockPanel>
                <BlockPanel id='tunnels'>
                    <div class='active-tunnels'>
                        <BlockHeader id='tunnels' title={t('Active tunnels')} count={ctrl.sessions.activeTunnels().length} />
                        <Show when={!ctrl.sessions.tunnelsCollapsed()}>
                            <div class='live-block-list'>
                                <For each={ctrl.sessions.activeTunnels()}>{(tunnel, i) =>
                                    <Collapsible open={ctrl.sessions.expandedTunnelIndex() === i()} onOpenChange={open => ctrl.sessions.setTunnelDetailsOpen(i(), open)}>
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
                                                    <RowAction icon='nf-fa-arrow_up_right_from_square' label={t('Open {url} in the browser', { url: tunnel.url })} onClick={e => ctrl.sessions.openTunnelUrl(tunnel, e)} />
                                                </Show>
                                                <Show when={tunnel.tab} fallback={
                                                    <RowAction icon='nf-fa-pen' label={t('Edit the profile tunnels')} onClick={e => ctrl.sessions.focusTunnelSession(tunnel, e)} />
                                                }>
                                                    <RowAction icon='nf-fa-terminal' label={t('Go to the session')} onClick={e => ctrl.sessions.focusTunnelSession(tunnel, e)} />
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
                        <Show when={!ctrl.recent.collapsed()}>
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

        <div class={['grabber', { resizing: ctrl.layout.resizing() }]} onMouseDown={e => ctrl.layout.startResize(e)} />

        <Show keyed when={is('menu') ? ctrl.menu.group() : null}>{group =>
            <PointContextMenu x={ctrl.menu.x()} y={ctrl.menu.y()} onClose={onMenuClose}>
                <MenuHeader name={group.name || t('Ungrouped')}><ProfileIcon icon={icon(group)} color={group.color} /></MenuHeader>
                {/* Reduced menu for 'ungrouped': only "move the selection here" */}
                <Show when={group.editable} fallback={<MoveSelectionHere group={group} />}>
                    <Show when={ctrl.drop.canMoveSelectionTo(group)}>
                        <MoveSelectionHere group={group} />
                    </Show>
                    <ContextMenuItem onSelect={() => void act.launchGroup(ctrl, group)}>
                        <MenuIcon class='nf-fa-play' />{t('Launch all sessions')}
                    </ContextMenuItem>
                    <NewEntries />
                    <ContextMenuSeparator />
                    <ContextMenuSub overlap gutter={4}>
                        <ManageTrigger />
                        <ContextMenuSubContent>
                            <RenameAndIcon />
                            <ContextMenuItem onSelect={() => void openFolderTransfer(ctrl, 'move')}>
                                <MenuIcon class='nf-fa-arrow_right' />{t('Move folder...')}
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => void openFolderTransfer(ctrl, 'copy')}>
                                <MenuIcon class='nf-fa-copy' />{t('Copy folder...')}
                            </ContextMenuItem>
                            <Show when={ctrl.settings.showNotes}>
                                <ContextMenuItem onSelect={() => void act.openNoteModal(ctrl)}>
                                    <MenuIcon class='nf-fa-note_sticky' />
                                    {ctrl.annotations.hasNote(group.id) ? t('Edit the note...') : t('Add a note...')}
                                </ContextMenuItem>
                            </Show>
                            <ContextMenuItem onSelect={() => act.toggleFavoriteGroupFromMenu(ctrl, group)}>
                                <MenuIcon class={ctrl.workspaces.isFavoriteGroup(group) ? 'nf-fa-star' : 'nf-fa-star_o'} />
                                {ctrl.workspaces.isFavoriteGroup(group) ? t('Remove from favorites') : t('Add to favorites')}
                            </ContextMenuItem>
                        </ContextMenuSubContent>
                    </ContextMenuSub>
                    <ContextMenuSub overlap gutter={4}>
                        <MoreTrigger />
                        <ContextMenuSubContent>
                            <SnippetsEntry />
                            <ContextMenuItem onSelect={() => void copyGroupStructure(ctrl, 'secrets')}>
                                <MenuIcon class='nf-fa-copy' />{t('Copy the structure (JSON)')}
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => void copyGroupStructure(ctrl, 'credentials')}>
                                <MenuIcon class='nf-fa-user_shield' />{t('Copy without credentials')}
                            </ContextMenuItem>
                            <HideEntry />
                        </ContextMenuSubContent>
                    </ContextMenuSub>
                    <ContextMenuSeparator />
                    <ContextMenuItem variant='destructive' onSelect={() => void act.deleteGroup(ctrl, group)}>
                        <MenuIcon class='nf-fa-trash' />{t('Delete')}
                    </ContextMenuItem>
                </Show>
            </PointContextMenu>
        }</Show>

        <Show when={ctrl.menu.root() && is('menu')}>
            <PointContextMenu x={ctrl.menu.x()} y={ctrl.menu.y()} onClose={onMenuClose}>
                <NewEntries />
                <ContextMenuItem onSelect={() => void pasteGroup(ctrl)}>
                    <MenuIcon class='nf-fa-paste' />{t('Paste the folder')}
                </ContextMenuItem>
                <Show when={!ctrl.tree.filtering}>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => ctrl.toggleCollapseAllFromMenu()}>
                        <MenuIcon class={ctrl.tree.anyGroupExpanded ? 'nf-fa-down_left_and_up_right_to_center' : 'nf-fa-up_right_and_down_left_from_center'} />
                        {ctrl.tree.anyGroupExpanded ? t('Collapse all') : t('Expand all')}
                    </ContextMenuItem>
                </Show>
            </PointContextMenu>
        </Show>

        <Show keyed when={is('menu') ? ctrl.menu.profile() : null}>{profile =>
            <PointContextMenu x={ctrl.menu.x()} y={ctrl.menu.y()} onClose={onMenuClose}>
                <MenuHeader name={profile.name ?? ''}><ProfileIcon icon={profile.icon} color={profile.color} /></MenuHeader>
                <Show when={act.canLaunchSelection(ctrl)}>
                    <ContextMenuItem onSelect={() => void act.launchSelection(ctrl)}>
                        <MenuIcon class='nf-fa-play' />
                        {t('Open selected ({count})', { count: ctrl.selection.size })}
                    </ContextMenuItem>
                </Show>
                <ContextMenuItem onSelect={() => void act.launchFromMenu(ctrl, profile)}>
                    <MenuIcon class='nf-fa-play' />{t('Launch the session')}
                </ContextMenuItem>
                <Show when={act.openTab(ctrl)}>
                    <ContextMenuItem onSelect={() => act.goToOpenTab(ctrl)}>
                        <MenuIcon class='nf-fa-arrow_up_right_from_square' />{t('Go to open tab')}
                    </ContextMenuItem>
                </Show>
                <Show when={act.hasTunnelSession(ctrl)}>
                    <ContextMenuItem onSelect={() => void act.disconnectTunnelSession(ctrl, profile.id)}>
                        <MenuIcon class='nf-md-power_plug_off' />{t('Disconnect')}
                    </ContextMenuItem>
                </Show>
                {/* A provider's or shared profile isn't in the config, so there is nothing to change or delete */}
                <Show when={!profile.isBuiltin}>
                    <ContextMenuItem onSelect={() => void act.editProfile(ctrl, profile)}>
                        <MenuIcon class='nf-fa-pen' />{t('Edit...')}
                    </ContextMenuItem>
                </Show>
                <ContextMenuItem onSelect={() => void act.duplicateProfile(ctrl, profile)}>
                    <MenuIcon class='nf-fa-copy' />{t('Duplicate')}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuSub overlap gutter={4}>
                    <ManageTrigger />
                    <ContextMenuSubContent>
                        <Show when={!profile.isBuiltin}><RenameAndIcon /></Show>
                        <Show when={ctrl.settings.showNotes}>
                            <ContextMenuItem onSelect={() => void act.openNoteModal(ctrl)}>
                                <MenuIcon class='nf-fa-note_sticky' />
                                {ctrl.annotations.hasNote(profile.id) ? t('Edit the note...') : t('Add a note...')}
                            </ContextMenuItem>
                        </Show>
                        <Show when={ctrl.settings.showTags}>
                            <ContextMenuItem onSelect={() => void act.openTagsModal(ctrl)}>
                                <MenuIcon class='nf-fa-tags' />
                                {ctrl.annotations.hasTags(profile.id) ? t('Edit the tags...') : t('Add tags...')}
                            </ContextMenuItem>
                        </Show>
                        <ContextMenuItem onSelect={() => act.toggleFavoriteFromMenu(ctrl, profile)}>
                            <MenuIcon class={ctrl.workspaces.isFavorite(profile) ? 'nf-fa-star' : 'nf-fa-star_o'} />
                            {ctrl.workspaces.isFavorite(profile) ? t('Remove from favorites') : t('Add to favorites')}
                        </ContextMenuItem>
                    </ContextMenuSubContent>
                </ContextMenuSub>
                <ContextMenuSub overlap gutter={4}>
                    <MoreTrigger />
                    <ContextMenuSubContent>
                        <SnippetsEntry />
                        <Show when={act.isSshProfileMenu(ctrl)}>
                            <ContextMenuItem onSelect={() => void act.openProfileTunnels(ctrl)}>
                                <MenuIcon class='nf-fa-link' />{t('Profile tunnels...')}
                            </ContextMenuItem>
                        </Show>
                        <HideEntry />
                    </ContextMenuSubContent>
                </ContextMenuSub>
                <Show when={!profile.isBuiltin}>
                    <ContextMenuSeparator />
                    <ContextMenuItem variant='destructive' onSelect={() => ctrl.menu.mode.set('confirmDeleteProfile')}>
                        <MenuIcon class='nf-fa-trash' />{t('Delete')}
                    </ContextMenuItem>
                </Show>
            </PointContextMenu>
        }</Show>

        <Show keyed when={is('workspaceMenu') ? ctrl.menu.workspace() : null}>{ws =>
            <PointContextMenu x={ctrl.menu.x()} y={ctrl.menu.y()} onClose={onMenuClose}>
                <MenuHeader name={ws.name} />
                <WorkspaceActions />
            </PointContextMenu>
        }</Show>

        <PointPopover
            open={popupTitle() !== null}
            // read again on every position check, outside any tracking scope
            x={ctrl.menu.x.peek()}
            y={ctrl.menu.y.peek()}
            title={popupTitle() ?? ''}
            class='sidebar-plus-popup tw:w-64'
            onClose={() => ctrl.menu.close()}
        >
            <Switch>
                <Match when={is('rename')}>
                    <Input class={SMALL_FIELD} value={ctrl.menu.input()}
                        onInput={e => ctrl.menu.input.set(e.currentTarget.value)}
                        onKeyDown={e => enter(e, () => void act.confirmRename(ctrl), () => ctrl.menu.close())} />
                    <Button size='sm' class='tw:mt-2' onClick={() => void act.confirmRename(ctrl)}>{t('Rename')}</Button>
                </Match>
                <Match when={is('createGroup')}>
                    <Input class={SMALL_FIELD} value={ctrl.menu.input()} placeholder={t('Folder name')}
                        onInput={e => ctrl.menu.input.set(e.currentTarget.value)}
                        onKeyDown={e => enter(e, () => void act.createGroup(ctrl))} />
                    <Button size='sm' class='tw:mt-2' onClick={() => void act.createGroup(ctrl)}>{t('Create')}</Button>
                </Match>
                <Match when={is('createProfile')}>
                    <div class='create-profile-list'>
                        <For each={ctrl.menu.templates()}>{e => <TemplateItem entry={e} />}</For>
                        <Show when={ctrl.menu.builtinTemplates().length}>
                            <Collapsible open={ctrl.menu.builtinTemplatesExpanded()} onOpenChange={open => ctrl.menu.builtinTemplatesExpanded.set(open)}>
                                <CollapsibleTrigger class='create-profile-item'>
                                    <i class='nf nf-fw nf-fa-terminal tw:me-2' />
                                    <span class='tw:flex-1 tw:text-start'>{t('Local session')}</span>
                                    <CollapsibleChevron />
                                </CollapsibleTrigger>
                                <CollapsibleContent class='create-profile-sublist'>
                                    <For each={ctrl.menu.builtinTemplates()}>{e => <TemplateItem entry={e} />}</For>
                                </CollapsibleContent>
                            </Collapsible>
                        </Show>
                    </div>
                </Match>
                <Match when={is('createWorkspace')}>
                    <Input class={SMALL_FIELD} value={ctrl.menu.input()} placeholder={t('Workspace name')}
                        onInput={e => ctrl.menu.input.set(e.currentTarget.value)}
                        onKeyDown={e => enter(e, () => void act.createWorkspace(ctrl))} />
                    <div class='tw:mt-2 tw:flex tw:flex-wrap tw:gap-1'>
                        <Button size='sm' onClick={() => void act.createWorkspace(ctrl)}>{t('Create')}</Button>
                        <Button variant='secondary' size='sm' onClick={() => void act.importWorkspace(ctrl)}>{t('Import from the clipboard')}</Button>
                    </div>
                </Match>
                <Match when={is('renameWorkspace') && ctrl.menu.workspace()}>
                    <Input class={SMALL_FIELD} value={ctrl.menu.input()}
                        onInput={e => ctrl.menu.input.set(e.currentTarget.value)}
                        onKeyDown={e => enter(e, () => void act.renameWorkspace(ctrl), () => ctrl.menu.close())} />
                    <Button size='sm' class='tw:mt-2' onClick={() => void act.renameWorkspace(ctrl)}>{t('Rename')}</Button>
                </Match>
                <Match when={is('workspaceColor') ? ctrl.menu.workspace() : null}>{ws => <>
                    <div class='color-picker-grid'>
                        <For each={ctrl.workspaces.colors()}>{c =>
                            <button type='button' class={['color-picker-item', { active: ws().color === c.value }]} style={{ 'background-color': c.value }}
                                aria-pressed={ws().color === c.value ? 'true' : 'false'} onClick={() => void act.setWorkspaceColor(ctrl, c.value)} title={c.name} aria-label={c.name} />
                        }</For>
                    </div>
                    <Show when={ws().color}>
                        <Button variant='ghost' size='sm' onClick={() => void act.setWorkspaceColor(ctrl, null)}>{t('Remove the color')}</Button>
                    </Show>
                </>}</Match>
            </Switch>
        </PointPopover>

        <ConfirmDialog
            open={!!profileToDelete()}
            onClose={() => ctrl.menu.close()}
            destructive
            title={t('Delete the profile')}
            description={(profileToDelete(), t('Delete "{name}"? This action is irreversible.', { name: deletedProfileName }))}
            confirmLabel={t('Delete')}
            onConfirm={() => {
                const profile = ctrl.menu.profile.peek()
                return profile ? act.deleteProfile(ctrl, profile) : undefined
            }}
        />

        <ConfirmDialog
            open={!!workspaceToDelete()}
            onClose={() => ctrl.menu.close()}
            destructive
            title={t('Delete the workspace')}
            description={(workspaceToDelete(), t('Delete "{name}"? Hidden profiles and folders become visible everywhere else. This action is irreversible.', { name: deletedWorkspaceName }))}
            confirmLabel={t('Delete')}
            onConfirm={() => act.deleteWorkspace(ctrl)}
        />
    </div>
    </>
}
