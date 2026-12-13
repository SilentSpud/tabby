import { createEffect, For, onCleanup, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    AppChromeService, dragState, draggable, dropList, useInjector, useTranslate,
    type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
} from 'tabby-core'
import { SidebarPlusTreeComponent } from './sidebarTree.component'
import { ProfileIcon } from './profileIcon'
import { dragPreview, toCdkDragDrop } from './dragDrop'
import { SidebarPlusSftpView } from './sftpPanel.view.tsx'
import { SidebarPlusTransfers } from './transfers.component.tsx'
import './sidebarTree.component.scss'

type Group = PartialProfileGroup<ProfileGroup> & { collapsed?: boolean, children?: Group[], profiles?: PartialProfile<Profile>[] }

/** Drag groups of tabby-core's dnd: folders exchange with folders, profiles with profile lists (cdkDropListConnectedTo). */
const GROUPS_DND = 'sidebar-plus-groups'
const PROFILES_DND = 'sidebar-plus-profiles'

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

    /** A plain array reached through the controller, re-read on every change (in-place mutations included). */
    const list = <T,>(arr: T[]|null|undefined): T[] => {
        ctrl.$version.track()
        return arr ? [...arr] : []
    }
    const px = (n: number) => `${n}px`

    // Angular lifecycle
    void ctrl.ngOnInit()
    onCleanup(() => ctrl.ngOnDestroy())
    createEffect(() => ctrl.$version.track(), () => {
        ctrl.$quiet(() => ctrl.ngAfterViewChecked())
    })

    // The top left corner: while the sidebar leaves room for the macOS
    // traffic lights itself, the tab bar drops its own inset (was a
    // `body:has(...)` CSS rule).
    const chrome = injector.get(AppChromeService)
    createEffect(() => ctrl.macInset && ctrl.hiddenAttr === null, owns => {
        chrome.claimCorner('top-left', 'sidebar-plus-tree', owns)
    })
    onCleanup(() => chrome.claimCorner('top-left', 'sidebar-plus-tree', false))

    // @HostListener('document:…'). On window, so that a popup's own
    // stopPropagation() keeps its clicks from closing it, as before.
    const onClick = (e: MouseEvent) => ctrl.onDocumentClick(e)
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
    window.addEventListener('click', onClick)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    onCleanup(() => {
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

    const icon = (g: { icon?: string|null }) => g.icon ?? 'far fa-folder'
    const groupName = (g: Group) => g.name || t('Ungrouped')

    // Every `a(href='#')` of the old template: keep the hash where it is
    const preventHash = (e: MouseEvent) => {
        if ((e.target as Element).closest?.('a[href="#"]')) {
            e.preventDefault()
        }
    }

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

    function ProfileRow (rowProps: { profile: PartialProfile<Profile>, group: Group, depth: number }): JSX.Element {
        const profile = rowProps.profile
        const group = rowProps.group
        const status = () => ctrl.getProfileStatus(profile)
        return <a
            class={['tree-item', {
                selected: ctrl.isProfileSelected(profile),
                'keyboard-active': profile.id === ctrl.keyboardProfileId && group.id === ctrl.keyboardGroupId,
                'drag-hidden': ctrl.isHiddenWhileDragging(profile),
            }]}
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
            href='#'
        >
            <div class='fw-20'><ProfileIcon class='ms-1' icon={ctrl.w(profile).icon} color={profile.color} /></div>
            <span
                class={['status-dot', 'ms-1', { 'status-dot-connected': status() === 'connected', 'status-dot-error': status() === 'error' }]}
                title={status() === 'connected' ? t('Connected') : status() === 'error' ? t('Disconnected') : t('No session')}
            />
            <span class='ms-2 no-wrap item-name' title={ctrl.w(profile).name}>{profile.name}</span>
            <Show when={ctrl.tagPills.get(profile.id ?? '')}>{pills =>
                <div class='profile-tags ms-1'>
                    <For each={pills()}>{pill =>
                        <span class='profile-tag' title={pill.text} style={{ '--sidebar-plus-tag-hue': String(pill.hue) }}>{pill.text}</span>
                    }</For>
                </div>
            }</Show>
            <Show when={ctrl.isFavorite(profile)}><div class='fa fa-fw fas fa-star ms-1 favorite-badge' /></Show>
            <Show when={ctrl.hasNote(profile.id)}>
                <div class='fa fa-fw fas fa-note-sticky ms-1 note-badge' title={ctrl.noteFor(profile.id)} />
            </Show>
            <Show when={ctrl.tunnelCount(profile)}>
                <div class='tunnel-badge ms-1' title={t('{count} tunnel(s) mounted on this session', { count: ctrl.tunnelCount(profile) })}>
                    <div class='fa fa-fw fas fa-link' />
                </div>
            </Show>
            <Show when={!ctrl.tunnelCount(profile) && ctrl.configuredTunnelCount(profile)}>
                <div class='tunnel-badge tunnel-badge-idle ms-1' title={t('{count} tunnel(s) configured: mounted when the session launches', { count: ctrl.configuredTunnelCount(profile) })}>
                    <div class='fa fa-fw fas fa-link' />
                </div>
            </Show>
            <Show when={ctrl.transferActivity(profile)?.up}>
                <div class='transfer-activity ms-1' title={t('Upload in progress')}><div class='fa fa-fw fas fa-arrow-up' /></div>
            </Show>
            <Show when={ctrl.transferActivity(profile)?.down}>
                <div class='transfer-activity ms-1' title={t('Download in progress')}><div class='fa fa-fw fas fa-arrow-down' /></div>
            </Show>
            <div class='actions'>
                <div class='action' onClick={e => ctrl.toggleFavorite(profile, e)}>
                    <div class={['fa fa-fw fa-star', ctrl.isFavorite(profile) ? 'fas' : 'far']} />
                </div>
                <div class='action' onClick={() => void ctrl.launchProfile(profile)}>
                    <div class='fa fa-fw fas fa-play' />
                </div>
            </div>
        </a>
    }

    /** `ng-template#recursiveGroup` */
    function GroupNode (nodeProps: { group: Group, depth: number }): JSX.Element {
        const group = nodeProps.group
        const depth = nodeProps.depth
        return <>
            <a
                class={['tree-item', { 'sidebar-plus-nest-target': ctrl.isNestTarget(group as any) }]}
                data-group-id={group.id}
                onClick={() => ctrl.toggleGroupCollapse(group as any)}
                onContextMenu={e => ctrl.onGroupContextMenu(e, group as any)}
                style={{ 'padding-left': px(depth * ctrl.indentStep) }}
                href='#'
            >
                <div class='fw-20'>
                    <div class={['fa fa-fw fas ms-1 text-muted', ctrl.w(group).collapsed ? 'fa-chevron-right' : 'fa-chevron-down']} />
                </div>
                <div class='fw-20'><ProfileIcon class='ms-1' icon={icon(ctrl.w(group))} color={group.color} /></div>
                <span class='ms-2 me-auto item-name' title={ctrl.w(group).name}>{groupName(ctrl.w(group))}</span>
                <Show when={ctrl.isFavoriteGroup(group)}><div class='fa fa-fw fas fa-star ms-1 favorite-badge' /></Show>
                <Show when={ctrl.hasNote(group.id)}>
                    <div class='fa fa-fw fas fa-note-sticky ms-1 note-badge' title={ctrl.noteFor(group.id)} />
                </Show>
            </a>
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
                <Show when={!ctrl.w(group).collapsed}>
                    <For each={list(group.profiles)}>{profile =>
                        <ProfileRow profile={profile} group={group} depth={depth} />
                    }</For>
                </Show>
            </div>
            {/* Kept in the DOM while collapsed, so a collapsed folder is still a drop target */}
            <div
                id={`groups-${group.id}`}
                class={dndClasses(GROUPS_DND)}
                ref={groupList(() => group.children ?? [], () => group.id)}
            >
                <Show when={!ctrl.w(group).collapsed}>
                    <For each={list(group.children)}>{child =>
                        <div ref={groupDraggable(child)}>
                            <GroupNode group={child} depth={depth + 1} />
                        </div>
                    }</For>
                </Show>
            </div>
        </>
    }

    const SubmenuEntries = (): JSX.Element => <>
        <a class='group-context-menu-item' onClick={e => ctrl.openSubmenuPanel('manage', e)} onMouseEnter={e => ctrl.openSubmenuPanel('manage', e)} onMouseLeave={() => ctrl.scheduleSubmenuClose()} href='#'>
            <div class='fa fa-fw fas fa-sliders me-2' />
            <span class='me-auto'>{t('Manage')}</span>
            <div class='fa fa-fw fas fa-chevron-right' />
        </a>
        <a class='group-context-menu-item' onClick={e => ctrl.openSubmenuPanel('more', e)} onMouseEnter={e => ctrl.openSubmenuPanel('more', e)} onMouseLeave={() => ctrl.scheduleSubmenuClose()} href='#'>
            <div class='fa fa-fw fas fa-ellipsis-h me-2' />
            <span class='me-auto'>{t('More')}</span>
            <div class='fa fa-fw fas fa-chevron-right' />
        </a>
    </>

    const stop = (e: Event) => e.stopPropagation()
    const at = () => ({ left: px(ctrl.contextMenuX), top: px(ctrl.contextMenuY) })
    const subAt = () => ({ left: px(ctrl.submenuX), top: px(ctrl.submenuY) })

    function Popup (p: { title: string, children: JSX.Element }): JSX.Element {
        return <div class='create-popup' style={at()} onClick={stop}>
            <div class='icon-picker-header'>
                <span>{p.title}</span>
                <a class='icon-picker-close' onClick={() => ctrl.closeContextMenu()} href='#'>×</a>
            </div>
            {p.children}
        </div>
    }

    const enter = (e: KeyboardEvent, ok: () => void, cancel?: () => void) => {
        if (e.key === 'Enter') {
            ok()
        } else if (e.key === 'Escape' && cancel) {
            cancel()
        }
    }

    return <div
        class={['sidebar-plus-tree-host', {
            'sidebar-plus-compact-rows': ctrl.compactRows,
            'sidebar-plus-wrap-names': ctrl.wrapNames,
            'sidebar-plus-wrap-unlimited': ctrl.wrapNamesUnlimited,
            'sidebar-plus-sessions-bottom': ctrl.activeSessionsAtBottom,
            'sidebar-plus-mac-inset': ctrl.macInset,
        }]}
        hidden={ctrl.hiddenAttr === null ? undefined : true}
        style={{ width: px(ctrl.panelWidth) }}
        onClick={preventHash}
    >
        <div class='p-2 sidebar-plus-content d-flex flex-column'>
            <div class='view-mode-bar d-flex align-items-center'>
                <Show when={!ctrl.sftpInDock}>
                    <a class={['view-mode-tab', { active: !ctrl.sftpMode }]} onClick={() => ctrl.setSftpMode(false)} title={t('Profiles')} href='#'>
                        <div class='fa fa-fw fas fa-list me-1' />
                        <span>{t('Profiles')}</span>
                    </a>
                </Show>
                <Show when={ctrl.showSftp && !ctrl.sftpInDock}>
                    <a class={['view-mode-tab', { active: ctrl.sftpMode }]} onClick={() => ctrl.setSftpMode(true)} title={t('SFTP of the active session')} href='#'>
                        <div class='fa fa-fw fas fa-folder-open me-1' />
                        <span>SFTP</span>
                    </a>
                </Show>
                <Show when={ctrl.sftpInDock}>
                    <a class={['view-mode-tab', { active: ctrl.sftpDockOpen }]} onClick={() => ctrl.toggleSftpDock()} title={t('Show or hide the SFTP panel')} href='#'>
                        <div class='fa fa-fw fas fa-folder-open me-1' />
                        <span>SFTP</span>
                    </a>
                </Show>
            </div>

            <Show when={ctrl.showActiveSessions && (ctrl.activeSessions.length || ctrl.tunnelSessionRows.length)}>
                <div class='active-sessions'>
                    <a class='active-sessions-header' onClick={() => ctrl.toggleActiveSessions()} href='#'>
                        <div class={['fa fa-fw fas me-1', ctrl.activeSessionsCollapsed ? 'fa-chevron-right' : 'fa-chevron-down']} />
                        <span class='me-auto'>{t('Active sessions')}</span>
                        <span class='active-sessions-count'>{ctrl.activeSessions.length + ctrl.tunnelSessionRows.length}</span>
                    </a>
                    <Show when={!ctrl.activeSessionsCollapsed}>
                        <div class='active-sessions-list'>
                            <For each={list(ctrl.tunnelSessionRows)}>{row =>
                                <a class='active-session tunnels-only-session' onClick={e => ctrl.openTunnelSessionTunnels(row, e)} title={row.tooltip} href='#'>
                                    <span class={['status-dot ms-1', { 'status-dot-connected': row.connected }]} />
                                    <div class='fw-20'><ProfileIcon class='ms-1' icon={row.icon} color={row.color} /></div>
                                    <span class='ms-2 me-auto no-wrap item-name'>{row.name}</span>
                                    <span class='session-uptime no-wrap'>
                                        <div class='fa fa-fw fas fa-link me-1' />{row.forwardCount}
                                    </span>
                                    <div class='actions'>
                                        <div class='action' onClick={e => void ctrl.disconnectTunnelSession(row.profileId, e)} title={t('Disconnect')}>
                                            <div class='fa fa-fw fas fa-plug-circle-xmark' />
                                        </div>
                                    </div>
                                </a>
                            }</For>
                            <For each={list(ctrl.activeSessions)}>{session =>
                                <a
                                    class={['active-session', { focused: ctrl.w(session).focused }]}
                                    onClick={e => ctrl.focusSession(session, e)}
                                    onMouseEnter={() => ctrl.onSessionHover(session, true)}
                                    onMouseLeave={() => ctrl.onSessionHover(session, false)}
                                    title={ctrl.sessionTooltip(session)}
                                    href='#'
                                >
                                    <span class={['status-dot ms-1', ctrl.sessionDotClass(session)]} />
                                    <div class='fw-20'><ProfileIcon class='ms-1' icon={ctrl.w(session).icon} color={session.color} /></div>
                                    <span class='ms-2 me-auto no-wrap item-name'>{ctrl.w(session).name}</span>
                                    <Show when={!ctrl.w(session).transferCount}>
                                        <span class='session-uptime no-wrap'>{ctrl.sessionUptime(session)}</span>
                                    </Show>
                                    <Show when={ctrl.w(session).transferCount}>
                                        <span class='session-transfer no-wrap'>{ctrl.w(session).transferLabel}</span>
                                    </Show>
                                    <div class='actions'>
                                        <div class='action' onClick={e => ctrl.openSessionSftp(session, e)} title={t('Open the SFTP of this session')}>
                                            <div class='fa fa-fw fas fa-folder-open' />
                                        </div>
                                    </div>
                                </a>
                            }</For>
                        </div>
                    </Show>
                </div>
            </Show>

            <Show when={ctrl.showRecentProfiles && !ctrl.sftpMode && ctrl.recentProfiles.length}>
                <div class='recent-profiles'>
                    <a class='active-sessions-header' onClick={() => ctrl.toggleRecentProfiles()} href='#'>
                        <div class={['fa fa-fw fas me-1', ctrl.recentProfilesCollapsed ? 'fa-chevron-right' : 'fa-chevron-down']} />
                        <span class='me-auto'>{t('Recently launched')}</span>
                        <span class='active-sessions-count'>{ctrl.recentProfiles.length}</span>
                    </a>
                    <Show when={!ctrl.recentProfilesCollapsed}>
                        <div>
                            <For each={ctrl.recentProfiles}>{profile =>
                                <a class='recent-profile' onClick={e => ctrl.launchRecentProfile(profile, e)} title={profile.name} href='#'>
                                    <div class='fw-20'><ProfileIcon class='ms-1' icon={profile.icon} color={profile.color} /></div>
                                    <span class='ms-2 no-wrap item-name'>{profile.name}</span>
                                </a>
                            }</For>
                        </div>
                    </Show>
                </div>
            </Show>

            <Show when={ctrl.showTunnels && !ctrl.sftpMode && ctrl.activeTunnels.length}>
                <div class='active-tunnels'>
                    <a class='active-sessions-header' onClick={() => ctrl.toggleActiveTunnels()} href='#'>
                        <div class={['fa fa-fw fas me-1', ctrl.activeTunnelsCollapsed ? 'fa-chevron-right' : 'fa-chevron-down']} />
                        <span class='me-auto'>{t('Active tunnels')}</span>
                        <span class='active-sessions-count'>{ctrl.activeTunnels.length}</span>
                    </a>
                    <Show when={!ctrl.activeTunnelsCollapsed}>
                        <div>
                            <For each={list(ctrl.activeTunnels)}>{(tunnel, i) => <>
                                <a
                                    class={['active-tunnel', { 'tunnel-waiting': tunnel.state === 'waiting', 'tunnel-lost': tunnel.state === 'lost' }]}
                                    onClick={e => ctrl.toggleTunnelDetails(i(), e)}
                                    title={tunnel.tooltip}
                                    href='#'
                                >
                                    <div class={['fa fa-fw fas ms-1 tunnel-icon', {
                                        'fa-link': tunnel.state === 'live',
                                        'fa-rotate': tunnel.state === 'waiting',
                                        'fa-link-slash': tunnel.state === 'lost',
                                    }]} />
                                    <span class='ms-2 me-auto no-wrap item-name'>{tunnel.label}</span>
                                    <Show when={tunnel.state === 'waiting'}><span class='tunnel-state'>{t('resuming…')}</span></Show>
                                    <Show when={tunnel.state === 'lost'}><span class='tunnel-state'>{t('not restored')}</span></Show>
                                    <span class='tunnel-session no-wrap'>{tunnel.sessionName}</span>
                                    <div class='actions'>
                                        <Show when={tunnel.url}>
                                            <div class='action' onClick={e => ctrl.openTunnelUrl(tunnel, e)} title={t('Open {url} in the browser', { url: tunnel.url })}>
                                                <div class='fa fa-fw fas fa-arrow-up-right-from-square' />
                                            </div>
                                        </Show>
                                        <Show when={tunnel.tab} fallback={
                                            <div class='action' onClick={e => ctrl.focusTunnelSession(tunnel, e)} title={t('Edit the profile tunnels')}>
                                                <div class='fa fa-fw fas fa-pen' />
                                            </div>
                                        }>
                                            <div class='action' onClick={e => ctrl.focusTunnelSession(tunnel, e)} title={t('Go to the session')}>
                                                <div class='fa fa-fw fas fa-terminal' />
                                            </div>
                                        </Show>
                                    </div>
                                </a>
                                <Show when={ctrl.expandedTunnelIndex === i()}>
                                    <div class='tunnel-details'><div class='no-wrap'>{tunnel.detail}</div></div>
                                </Show>
                            </>}</For>
                        </div>
                    </Show>
                </div>
            </Show>

            {/* Hidden, not removed, when the tree shows: the SFTP panels are cached (see sftpPanel.component.ts) */}
            <Show when={ctrl.showSftp && !ctrl.sftpInDock}>
                <SidebarPlusSftpView
                    class={['flex-grow-1', ctrl.sftpMode ? '' : 'd-none'].join(' ')}
                    active={ctrl.sftpMode}
                    onClosed={() => ctrl.setSftpMode(false)}
                    api={panel => ctrl.$quiet(() => { ctrl.sftpPanel = panel })}
                />
            </Show>

            <Show when={ctrl.showTransfers && !ctrl.transfersInDock}>
                <SidebarPlusTransfers />
            </Show>

            <Show when={!ctrl.sftpMode && (ctrl.showActiveToggle || (ctrl.showWorkspaces && ctrl.workspaceSelectorMode === 'tabs'))}>
                <div class='workspace-bar d-flex align-items-center flex-wrap'>
                    <Show when={ctrl.showActiveToggle}>
                        <a class={['workspace-tab workspace-tab-active-only', { active: ctrl.activeOnly }]} onClick={() => ctrl.toggleActiveOnly()} title={t('Only the profiles with an open tab')} href='#'>
                            <div class='fa fa-fw fas fa-plug me-1' />
                            <span>{t('Active')}</span>
                        </a>
                    </Show>
                    <Show when={ctrl.showWorkspaces && ctrl.workspaceSelectorMode === 'tabs'}>
                        <a class={['workspace-tab', { active: ctrl.activeWorkspaceId === 'all' }]} onClick={() => ctrl.selectWorkspace('all')} href='#'>{t('All')}</a>
                        <For each={list(ctrl.workspaces)}>{ws =>
                            <a
                                class={['workspace-tab', { active: ctrl.activeWorkspaceId === ws.id }]}
                                onClick={() => ctrl.selectWorkspace(ws.id)}
                                onContextMenu={e => ctrl.onWorkspaceTabContextMenu(e, ws)}
                                title={ctrl.w(ws).name}
                                href='#'
                            >
                                <Show when={ctrl.w(ws).icon}><ProfileIcon class='me-1' icon={ws.icon} /></Show>
                                <span>{ctrl.w(ws).name}</span>
                                <Show when={ctrl.w(ws).color}><div class='workspace-color-dot' style={{ 'background-color': ws.color }} /></Show>
                            </a>
                        }</For>
                        <a class='workspace-tab workspace-tab-add' onClick={e => ctrl.openCreateWorkspacePrompt(e)} title={t('New workspace')} href='#'>
                            <div class='fa fa-fw fas fa-plus' />
                        </a>
                    </Show>
                </div>
            </Show>

            <Show when={ctrl.showWorkspaces && !ctrl.sftpMode && ctrl.workspaceSelectorMode === 'dropdown'}>
                <a class='workspace-bar-compact d-flex align-items-center' onClick={e => ctrl.openWorkspaceSwitcher(e)} title={ctrl.activeWorkspace?.name ?? t('All')} href='#'>
                    <Show when={ctrl.activeWorkspace?.icon}><ProfileIcon class='me-1' icon={ctrl.activeWorkspace?.icon} /></Show>
                    <span class='me-auto no-wrap'>{ctrl.activeWorkspace?.name ?? t('All')}</span>
                    <Show when={ctrl.activeWorkspace?.color}>
                        <div class='workspace-color-dot' style={{ 'background-color': ctrl.activeWorkspace?.color }} />
                    </Show>
                    <div class='fa fa-fw fas fa-chevron-down ms-1' />
                </a>
            </Show>

            <Show when={ctrl.showFilter && !ctrl.sftpMode}>
                <div class='d-flex align-items-center gap-1 mb-1'>
                    <input
                        ref={el => ctrl.$quiet(() => { ctrl.filterInput = { nativeElement: el } })}
                        class='form-control form-control-sm'
                        type='text'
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
                        <button type='button' class={['btn btn-sm btn-hidden-toggle', { active: ctrl.showHiddenPanel }]} onClick={() => { ctrl.showHiddenPanel = !ctrl.showHiddenPanel }} title={t('Hidden items in this workspace')}>
                            <div class='fa fa-fw fas fa-eye-slash' />
                        </button>
                    </Show>
                    <button type='button' class='btn btn-sm btn-hidden-toggle' disabled={ctrl.filtering} onClick={() => ctrl.toggleCollapseAll()} title={ctrl.anyGroupExpanded ? t('Collapse all') : t('Expand all')}>
                        <div class={['fa fa-fw fas', ctrl.anyGroupExpanded ? 'fa-down-left-and-up-right-to-center' : 'fa-up-right-and-down-left-from-center']} />
                    </button>
                </div>
            </Show>

            <Show when={(ctrl.selectionActive || ctrl.selectionNotice) && !ctrl.sftpMode}>
                <div class='selection-bar'>
                    <Show when={ctrl.selectionNotice} fallback={<>
                        <div class='d-flex align-items-center'>
                            <span class='me-auto'>{t('{count, plural, one {# profile selected} other {# profiles selected}}', { count: ctrl.selectedProfileIds.size })}</span>
                            <div class='selection-clear' onClick={() => ctrl.clearSelection()} title={t('Clear the selection')}>
                                <div class='fa fa-fw fas fa-xmark' />
                            </div>
                        </div>
                        <div class='selection-hint'>{t('Drag the selection, or right-click the destination folder')}</div>
                    </>}>
                        <div class='d-flex align-items-center'>
                            <div class='fa fa-fw fas fa-check me-2' />
                            <span class='me-auto'>{ctrl.selectionNotice}</span>
                        </div>
                    </Show>
                </div>
            </Show>

            <Show when={ctrl.showHiddenPanel && !ctrl.sftpMode}>
                <div class='hidden-items-panel'>
                    <Show when={!ctrl.hiddenGroupsInWorkspace.length && !ctrl.hiddenProfilesInWorkspace.length}>
                        <div class='text-muted small'>{t('No hidden items in this workspace.')}</div>
                    </Show>
                    <For each={ctrl.hiddenGroupsInWorkspace}>{g =>
                        <div class='hidden-item'>
                            <ProfileIcon class='me-2' icon={icon(g)} color={g.color} />
                            <span class='me-auto no-wrap'>{g.name || t('Ungrouped')}</span>
                            <a class='action' onClick={() => void ctrl.restoreGroupInWorkspace(g)} title={t('Show again')} href='#'><div class='fa fa-fw fas fa-eye' /></a>
                        </div>
                    }</For>
                    <For each={ctrl.hiddenProfilesInWorkspace}>{p =>
                        <div class='hidden-item'>
                            <ProfileIcon class='me-2' icon={p.icon} color={p.color} />
                            <span class='me-auto no-wrap'>{p.name}</span>
                            <a class='action' onClick={() => void ctrl.restoreProfileInWorkspace(p)} title={t('Show again')} href='#'><div class='fa fa-fw fas fa-eye' /></a>
                        </div>
                    }</For>
                </div>
            </Show>

            <Show when={!ctrl.showHiddenPanel && !ctrl.sftpMode}>
                <div
                    class='sidebar-plus-tree h-100'
                    ref={el => ctrl.$quiet(() => { ctrl.treeScroll = { nativeElement: el } })}
                    onContextMenu={e => ctrl.onSidebarContextMenu(e)}
                >
                    <div
                        id='groups-root'
                        class={['d-flex flex-column p-2 sidebar-plus-tree-container', dndClasses(GROUPS_DND)]}
                        ref={groupList(() => ctrl.rootGroups as Group[], () => null)}
                    >
                        <For each={list(ctrl.rootGroups as Group[])}>{group =>
                            <div ref={groupDraggable(group)}>
                                <GroupNode group={group} depth={0} />
                            </div>
                        }</For>
                        <Show when={ctrl.narrowedToOpen && !ctrl.rootGroups.length}>
                            <div class='text-muted small px-2'>{t('No open session in this view.')}</div>
                        </Show>
                    </div>
                </div>
            </Show>
        </div>

        <div class={['grabber', { resizing: ctrl.panelIsResizing }]} onMouseDown={e => ctrl.startResize(e)} />

        {/* Reduced menu for 'ungrouped': only "move the selection here" */}
        <Show when={ctrl.contextMenuGroup && ctrl.isMenuMode && !ctrl.contextMenuGroup.editable ? ctrl.contextMenuGroup : null}>{group =>
            <div class='group-context-menu' style={at()} onClick={stop}>
                <div class='group-context-menu-header'>
                    <ProfileIcon class='me-2' icon={icon(group())} color={group().color} />
                    <span class='no-wrap'>{group().name || t('Ungrouped')}</span>
                </div>
                <a class='group-context-menu-item' onClick={() => void ctrl.moveSelectionToGroup(group())} href='#'>
                    <div class='fa fa-fw fas fa-arrow-right-to-bracket me-2' />
                    {t('Move the selection here ({count})', { count: ctrl.selectedProfileIds.size })}
                </a>
            </div>
        }</Show>

        <Show when={ctrl.contextMenuGroup && ctrl.isMenuMode && ctrl.contextMenuGroup.editable ? ctrl.contextMenuGroup : null}>{group =>
            <div class='group-context-menu' style={at()} onClick={stop}>
                <div class='group-context-menu-header'>
                    <ProfileIcon class='me-2' icon={icon(group())} color={group().color} />
                    <span class='no-wrap'>{group().name || t('Ungrouped')}</span>
                </div>
                <Show when={ctrl.canMoveSelectionTo(group())}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.moveSelectionToGroup(group())} href='#'>
                        <div class='fa fa-fw fas fa-arrow-right-to-bracket me-2' />
                        {t('Move the selection here ({count})', { count: ctrl.selectedProfileIds.size })}
                    </a>
                </Show>
                <a class='group-context-menu-item' onClick={() => void ctrl.launchGroupSessions(group())} href='#'>
                    <div class='fa fa-fw fas fa-play me-2' />{t('Launch all sessions')}
                </a>
                <a class='group-context-menu-item' onClick={() => ctrl.openCreateGroupPrompt()} href='#'>
                    <div class='fa fa-fw fas fa-folder-plus me-2' />{t('New folder...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openCreateProfilePicker()} href='#'>
                    <div class='fa fa-fw fas fa-plus me-2' />{t('New profile...')}
                </a>
                <div class='group-context-menu-separator' />
                <SubmenuEntries />
                <div class='group-context-menu-separator' />
                <a class='group-context-menu-item' onClick={() => void ctrl.deleteGroup(group())} href='#'>
                    <div class='fa fa-fw fas fa-trash me-2' />{t('Delete')}
                </a>
            </div>
        }</Show>

        <Show when={ctrl.activeSubmenu === 'manage' && ctrl.contextMenuGroup && ctrl.isMenuMode && ctrl.contextMenuGroup.editable ? ctrl.contextMenuGroup : null}>{group =>
            <div class='group-context-submenu' style={subAt()} onClick={stop} onMouseEnter={() => ctrl.cancelSubmenuClose()} onMouseLeave={() => ctrl.scheduleSubmenuClose()}>
                <a class='group-context-menu-item' onClick={() => ctrl.openRenamePrompt()} href='#'>
                    <div class='fa fa-fw fas fa-i-cursor me-2' />{t('Rename...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openIconPicker()} href='#'>
                    <div class='fa fa-fw fas fa-icons me-2' />{t('Change the icon...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openFolderTransfer('move')} href='#'>
                    <div class='fa fa-fw fas fa-arrow-right me-2' />{t('Move folder...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openFolderTransfer('copy')} href='#'>
                    <div class='fa fa-fw fas fa-copy me-2' />{t('Copy folder...')}
                </a>
                <Show when={ctrl.showNotes}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.openNoteModal()} href='#'>
                        <div class='fa fa-fw fas fa-note-sticky me-2' />
                        {ctrl.hasNote(group().id) ? t('Edit the note...') : t('Add a note...')}
                    </a>
                </Show>
                <a class='group-context-menu-item' onClick={e => ctrl.toggleFavoriteGroupFromMenu(group(), e)} href='#'>
                    <div class={['fa fa-fw me-2 fa-star', ctrl.isFavoriteGroup(group()) ? 'fas' : 'far']} />
                    {ctrl.isFavoriteGroup(group()) ? t('Remove from favorites') : t('Add to favorites')}
                </a>
            </div>
        }</Show>

        <Show when={ctrl.activeSubmenu === 'more' && ctrl.contextMenuGroup && ctrl.isMenuMode && ctrl.contextMenuGroup.editable}>
            <div class='group-context-submenu' style={subAt()} onClick={stop} onMouseEnter={() => ctrl.cancelSubmenuClose()} onMouseLeave={() => ctrl.scheduleSubmenuClose()}>
                <Show when={ctrl.showSnippets}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.openSnippetsModal()} href='#'>
                        <div class='fa fa-fw fas fa-terminal me-2' />Snippets...
                    </a>
                </Show>
                <a class='group-context-menu-item' onClick={() => void ctrl.copyGroupStructure('secrets')} href='#'>
                    <div class='fa fa-fw fas fa-copy me-2' />{t('Copy the structure (JSON)')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.copyGroupStructure('credentials')} href='#'>
                    <div class='fa fa-fw fas fa-user-shield me-2' />{t('Copy without credentials')}
                </a>
                <Show when={ctrl.activeWorkspace}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.hideInActiveWorkspace()} href='#'>
                        <div class='fa fa-fw fas fa-eye-slash me-2' />{t('Hide in this workspace')}
                    </a>
                </Show>
            </div>
        </Show>

        <Show when={ctrl.contextMenuRoot && ctrl.isMenuMode}>
            <div class='group-context-menu' style={at()} onClick={stop}>
                <a class='group-context-menu-item' onClick={() => ctrl.openCreateGroupPrompt()} href='#'>
                    <div class='fa fa-fw fas fa-folder-plus me-2' />{t('New folder...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openCreateProfilePicker()} href='#'>
                    <div class='fa fa-fw fas fa-plus me-2' />{t('New profile...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.pasteGroup()} href='#'>
                    <div class='fa fa-fw fas fa-paste me-2' />{t('Paste the folder')}
                </a>
                <Show when={!ctrl.filtering}>
                    <div class='group-context-menu-separator' />
                    <a class='group-context-menu-item' onClick={() => ctrl.toggleCollapseAllFromMenu()} href='#'>
                        <div class={['fa fa-fw fas me-2', ctrl.anyGroupExpanded ? 'fa-down-left-and-up-right-to-center' : 'fa-up-right-and-down-left-from-center']} />
                        {ctrl.anyGroupExpanded ? t('Collapse all') : t('Expand all')}
                    </a>
                </Show>
            </div>
        </Show>

        <Show when={ctrl.isMenuMode ? ctrl.contextMenuProfile : null}>{profile =>
            <div class='group-context-menu' style={at()} onClick={stop}>
                <div class='group-context-menu-header'>
                    <ProfileIcon class='me-2' icon={profile().icon} color={profile().color} />
                    <span class='no-wrap'>{profile().name}</span>
                </div>
                <Show when={ctrl.canLaunchSelection}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.launchSelectedProfiles()} href='#'>
                        <div class='fa fa-fw fas fa-play me-2' />
                        {t('Open selected ({count})', { count: ctrl.selectedProfileIds.size })}
                    </a>
                </Show>
                <a class='group-context-menu-item' onClick={() => void ctrl.launchProfileFromMenu(profile())} href='#'>
                    <div class='fa fa-fw fas fa-play me-2' />{t('Launch the session')}
                </a>
                <Show when={ctrl.contextMenuOpenTab}>
                    <a class='group-context-menu-item' onClick={() => ctrl.goToOpenTab()} href='#'>
                        <div class='fa fa-fw fas fa-arrow-up-right-from-square me-2' />{t('Go to open tab')}
                    </a>
                </Show>
                <Show when={ctrl.contextMenuTunnelSession}>
                    <a class='group-context-menu-item' onClick={e => void ctrl.disconnectTunnelSession(profile().id, e)} href='#'>
                        <div class='fa fa-fw fas fa-plug-circle-xmark me-2' />{t('Disconnect')}
                    </a>
                </Show>
                <a class='group-context-menu-item' onClick={() => void ctrl.editProfile(profile())} href='#'>
                    <div class='fa fa-fw fas fa-pen me-2' />{t('Edit...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.duplicateProfile(profile())} href='#'>
                    <div class='fa fa-fw fas fa-copy me-2' />{t('Duplicate')}
                </a>
                <div class='group-context-menu-separator' />
                <SubmenuEntries />
                <div class='group-context-menu-separator' />
                <a class='group-context-menu-item' onClick={() => ctrl.confirmDeleteProfile()} href='#'>
                    <div class='fa fa-fw fas fa-trash me-2' />{t('Delete')}
                </a>
            </div>
        }</Show>

        <Show when={ctrl.activeSubmenu === 'manage' && ctrl.isMenuMode ? ctrl.contextMenuProfile : null}>{profile =>
            <div class='group-context-submenu' style={subAt()} onClick={stop} onMouseEnter={() => ctrl.cancelSubmenuClose()} onMouseLeave={() => ctrl.scheduleSubmenuClose()}>
                <a class='group-context-menu-item' onClick={() => ctrl.openRenamePrompt()} href='#'>
                    <div class='fa fa-fw fas fa-i-cursor me-2' />{t('Rename...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openIconPicker()} href='#'>
                    <div class='fa fa-fw fas fa-icons me-2' />{t('Change the icon...')}
                </a>
                <Show when={ctrl.showNotes}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.openNoteModal()} href='#'>
                        <div class='fa fa-fw fas fa-note-sticky me-2' />
                        {ctrl.hasNote(profile().id) ? t('Edit the note...') : t('Add a note...')}
                    </a>
                </Show>
                <Show when={ctrl.showTags}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.openTagsModal()} href='#'>
                        <div class='fa fa-fw fas fa-tags me-2' />
                        {ctrl.hasTags(profile().id) ? t('Edit the tags...') : t('Add tags...')}
                    </a>
                </Show>
                <a class='group-context-menu-item' onClick={e => ctrl.toggleFavoriteFromMenu(profile(), e)} href='#'>
                    <div class={['fa fa-fw me-2 fa-star', ctrl.isFavorite(profile()) ? 'fas' : 'far']} />
                    {ctrl.isFavorite(profile()) ? t('Remove from favorites') : t('Add to favorites')}
                </a>
            </div>
        }</Show>

        <Show when={ctrl.activeSubmenu === 'more' && ctrl.contextMenuProfile && ctrl.isMenuMode}>
            <div class='group-context-submenu' style={subAt()} onClick={stop} onMouseEnter={() => ctrl.cancelSubmenuClose()} onMouseLeave={() => ctrl.scheduleSubmenuClose()}>
                <Show when={ctrl.showSnippets}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.openSnippetsModal()} href='#'>
                        <div class='fa fa-fw fas fa-terminal me-2' />Snippets...
                    </a>
                </Show>
                <Show when={ctrl.isSshProfileMenu}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.openProfileTunnels()} href='#'>
                        <div class='fa fa-fw fas fa-link me-2' />{t('Profile tunnels...')}
                    </a>
                </Show>
                <Show when={ctrl.activeWorkspace}>
                    <a class='group-context-menu-item' onClick={() => void ctrl.hideInActiveWorkspace()} href='#'>
                        <div class='fa fa-fw fas fa-eye-slash me-2' />{t('Hide in this workspace')}
                    </a>
                </Show>
            </div>
        </Show>

        <Show when={ctrl.isRenameMode}>
            <Popup title={t('Rename')}>
                <input class='form-control form-control-sm mt-1' type='text' value={ctrl.renameValue}
                    onInput={e => { ctrl.renameValue = e.currentTarget.value }}
                    onKeyDown={e => enter(e, () => void ctrl.confirmRename(), () => ctrl.closeContextMenu())} />
                <button class='btn btn-sm btn-primary mt-2' onClick={() => void ctrl.confirmRename()}>{t('Rename')}</button>
            </Popup>
        </Show>

        <Show when={ctrl.isCreateGroupMode}>
            <Popup title={t('New folder')}>
                <input class='form-control form-control-sm mt-1' type='text' value={ctrl.newGroupName} placeholder={t('Folder name')}
                    onInput={e => { ctrl.newGroupName = e.currentTarget.value }}
                    onKeyDown={e => enter(e, () => void ctrl.createGroup())} />
                <button class='btn btn-sm btn-primary mt-2' onClick={() => void ctrl.createGroup()}>{t('Create')}</button>
            </Popup>
        </Show>

        <Show when={ctrl.isCreateProfileMode}>
            <Popup title={t('New profile')}>
                <div class='create-profile-list'>
                    <For each={ctrl.profileTemplates}>{e =>
                        <a class='create-profile-item' onClick={() => void ctrl.pickProfileTemplate(e)} href='#'>
                            <ProfileIcon class='me-2' icon={e.template.icon} />
                            <span>{e.template.name}</span>
                        </a>
                    }</For>
                </div>
            </Popup>
        </Show>

        <Show when={ctrl.isConfirmDeleteProfileMode ? ctrl.contextMenuProfile : null}>{profile =>
            <Popup title={t('Delete the profile')}>
                <div class='small mb-2'>{t('Delete "{name}"? This action is irreversible.', { name: profile().name })}</div>
                <div class='d-flex gap-2'>
                    <button class='btn btn-sm btn-danger' onClick={() => void ctrl.deleteProfile(profile())}>{t('Delete')}</button>
                    <button class='btn btn-sm btn-secondary' onClick={() => ctrl.closeContextMenu()}>{t('Cancel')}</button>
                </div>
            </Popup>
        }</Show>

        <Show when={ctrl.isWorkspaceMenuMode ? ctrl.contextMenuWorkspace : null}>{ws =>
            <div class='group-context-menu' style={at()} onClick={stop}>
                <div class='group-context-menu-header'><span class='no-wrap'>{ws().name}</span></div>
                <a class='group-context-menu-item' onClick={() => ctrl.openRenameWorkspacePrompt()} href='#'>
                    <div class='fa fa-fw fas fa-i-cursor me-2' />{t('Rename...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.openIconPicker()} href='#'>
                    <div class='fa fa-fw fas fa-icons me-2' />{t('Icon...')}
                </a>
                <a class='group-context-menu-item' onClick={() => ctrl.openWorkspaceColorPicker()} href='#'>
                    <div class='fa fa-fw fas fa-palette me-2' />{t('Color...')}
                </a>
                <a class='group-context-menu-item' onClick={() => void ctrl.copyWorkspace()} href='#'>
                    <div class='fa fa-fw fas fa-copy me-2' />{t('Copy (JSON)')}
                </a>
                <a class='group-context-menu-item' onClick={() => ctrl.confirmDeleteWorkspacePrompt()} href='#'>
                    <div class='fa fa-fw fas fa-trash me-2' />{t('Delete')}
                </a>
            </div>
        }</Show>

        <Show when={ctrl.workspaceSwitcherOpen}>
            <div class='group-context-menu workspace-switcher-menu' style={{ left: px(ctrl.workspaceSwitcherX), top: px(ctrl.workspaceSwitcherY) }} onClick={stop}>
                <a class={['group-context-menu-item', { active: ctrl.activeWorkspaceId === 'all' }]} onClick={() => ctrl.selectWorkspace('all')} href='#'>{t('All')}</a>
                <For each={list(ctrl.workspaces)}>{ws =>
                    <a class={['group-context-menu-item', { active: ctrl.activeWorkspaceId === ws.id }]} onClick={() => ctrl.selectWorkspace(ws.id)} title={ctrl.w(ws).name} href='#'>
                        <Show when={ctrl.w(ws).icon}><ProfileIcon class='me-2' icon={ws.icon} /></Show>
                        <span class='me-auto no-wrap'>{ctrl.w(ws).name}</span>
                        <Show when={ctrl.w(ws).color}><div class='workspace-color-dot' style={{ 'background-color': ws.color }} /></Show>
                        <div class='group-context-menu-item-btn' onClick={e => ctrl.openWorkspaceMenuFromSwitcher(e, ws)} title={t('Manage this workspace')}>
                            <div class='fa fa-fw fas fa-ellipsis-h' />
                        </div>
                    </a>
                }</For>
                <a class='group-context-menu-item' onClick={e => ctrl.openCreateWorkspaceFromSwitcher(e)} href='#'>
                    <div class='fa fa-fw fas fa-plus me-2' />{t('New workspace...')}
                </a>
            </div>
        </Show>

        <Show when={ctrl.isCreateWorkspaceMode}>
            <Popup title={t('New workspace')}>
                <input class='form-control form-control-sm mt-1' type='text' value={ctrl.newWorkspaceName} placeholder={t('Workspace name')}
                    onInput={e => { ctrl.newWorkspaceName = e.currentTarget.value }}
                    onKeyDown={e => enter(e, () => void ctrl.createWorkspace())} />
                <button class='btn btn-sm btn-primary mt-2' onClick={() => void ctrl.createWorkspace()}>{t('Create')}</button>
                <button class='btn btn-sm btn-secondary mt-1' onClick={() => void ctrl.importWorkspaceFromClipboard()}>{t('Import from the clipboard')}</button>
            </Popup>
        </Show>

        <Show when={ctrl.isRenameWorkspaceMode && ctrl.contextMenuWorkspace}>
            <Popup title={t('Rename the workspace')}>
                <input class='form-control form-control-sm mt-1' type='text' value={ctrl.renameWorkspaceValue}
                    onInput={e => { ctrl.renameWorkspaceValue = e.currentTarget.value }}
                    onKeyDown={e => enter(e, () => void ctrl.confirmRenameWorkspace(), () => ctrl.closeContextMenu())} />
                <button class='btn btn-sm btn-primary mt-2' onClick={() => void ctrl.confirmRenameWorkspace()}>{t('Rename')}</button>
            </Popup>
        </Show>

        <Show when={ctrl.isWorkspaceColorMode ? ctrl.contextMenuWorkspace : null}>{ws =>
            <Popup title={t('Workspace color')}>
                <Show when={ws().color}>
                    <a class='small d-block mb-1' onClick={() => void ctrl.clearWorkspaceColor()} href='#'>{t('Remove the color')}</a>
                </Show>
                <div class='color-picker-grid'>
                    <For each={ctrl.workspaceColors}>{c =>
                        <a class={['color-picker-item', { active: ws().color === c.value }]} style={{ 'background-color': c.value }}
                            onClick={() => void ctrl.applyWorkspaceColor(c.value)} title={c.name} href='#' />
                    }</For>
                </div>
            </Popup>
        }</Show>

        <Show when={ctrl.isConfirmDeleteWorkspaceMode ? ctrl.contextMenuWorkspace : null}>{ws =>
            <Popup title={t('Delete the workspace')}>
                <div class='small mb-2'>{t('Delete "{name}"? Hidden profiles and folders become visible everywhere else. This action is irreversible.', { name: ws().name })}</div>
                <div class='d-flex gap-2'>
                    <button class='btn btn-sm btn-danger' onClick={() => void ctrl.deleteWorkspace()}>{t('Delete')}</button>
                    <button class='btn btn-sm btn-secondary' onClick={() => ctrl.closeContextMenu()}>{t('Cancel')}</button>
                </div>
            </Popup>
        }</Show>

        <div class='sidebar-plus-footer'>
            <div class='sidebar-plus-footer-brand no-wrap'>
                <a class='footer-name' onClick={e => ctrl.openExternalLink(ctrl.repositoryUrl, e)} title={t('Open the project repository')} href='#'>better-sidebar</a>
                <span class='footer-by'> by </span>
                <a class='footer-by-author' onClick={e => ctrl.openExternalLink(ctrl.authorUrl, e)} title={t('Open the author profile on GitHub')} href='#'>TooMuhtsh</a>
                <span class='footer-version'>v{ctrl.pluginVersion}</span>
            </div>
            <a class='sidebar-plus-gear' onClick={() => ctrl.openPluginSettings()} title={t('Better Sidebar settings')} href='#'>
                <div class='fa fa-fw fas fa-cog' />
            </a>
        </div>
    </div>
}
