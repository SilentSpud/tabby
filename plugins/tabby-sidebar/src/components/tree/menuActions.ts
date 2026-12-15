import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import type { ForwardedPortConfig, SSHTabComponent } from '../../host'
import { openProfileModal, PROFILE_MODAL_UNAVAILABLE } from '../../profileModal'
import { parseTagsInput } from '../../profileTags'
import { focusTab } from '../../tabs'
import { IconPickerModal } from '../iconPickerModal.component.tsx'
import { NoteModal } from '../noteModal.component.tsx'
import { TagsModal } from '../tagsModal.component.tsx'
import { TunnelsModal } from '../tunnelsModal.component.tsx'
import type { TreeContext } from './context'
import { pointOf, type ProfileTemplate } from './contextMenu'
import { openSettingsTab } from './snippetActions'
import { isBuiltinFolderProfile } from './treeShape'
import type { TreeGroup } from './types'

/**
 * The context menus' actions, over the models. Each closes the menu it came
 * from; a menu target is read before closing, which clears it.
 */

////// OPENING //////

/** "ungrouped" is not editable but takes a selection: its menu then only offers the move */
export function openGroupMenu (cx: TreeContext, event: MouseEvent, group: TreeGroup): void {
    const at = pointOf(event)
    if (group.editable || cx.drop.canMoveSelectionTo(group)) {
        cx.menu.openOn({ group }, at)
    }
}

/** Right-clicking outside the selection drops it, as in a file manager */
export function openProfileMenu (cx: TreeContext, event: MouseEvent, profile: PartialProfile<Profile>): void {
    const at = pointOf(event)
    if (!cx.selection.isSelected(profile)) {
        cx.selection.clear()
    }
    cx.menu.openOn({ profile }, at)
}

/** The empty space: creation at the root */
export function openRootMenu (cx: TreeContext, event: MouseEvent): void {
    cx.menu.openOn({ root: true }, pointOf(event))
}

/** A workspace tab's own menu, at the cursor */
export function openWorkspaceMenu (cx: TreeContext, event: MouseEvent, workspace: SidebarWorkspace): void {
    cx.menu.openOn({ workspace }, pointOf(event), 'workspaceMenu')
}

/** The new-workspace popup, at the "+" tab or under the switcher bar */
export function openCreateWorkspace (cx: TreeContext, at: MouseEvent|{ x: number, y: number }): void {
    cx.menu.openOn({}, at instanceof MouseEvent ? pointOf(at) : at, 'createWorkspace')
    cx.menu.input.set('')
}

/** Points the popups at a workspace picked in the switcher's Manage submenu */
export function targetWorkspace (cx: TreeContext, workspace: SidebarWorkspace, at: { x: number, y: number }): void {
    cx.menu.openOn({ workspace }, at)
}

/** Only for a single profile, or the profile or folder the menu is on */
export function openRename (cx: TreeContext): void {
    cx.menu.prompt('rename', cx.menu.profile.peek()?.name ?? cx.menu.group.peek()?.name ?? '')
}

export function openRenameWorkspace (cx: TreeContext): void {
    cx.menu.prompt('renameWorkspace', cx.menu.workspace.peek()?.name ?? '')
}

////// LAUNCHING //////

export async function launchFromMenu (cx: TreeContext, profile: PartialProfile<Profile>): Promise<void> {
    cx.menu.close()
    await cx.launcher.launch(profile)
}

/** "Open selected" shows on a selected row's menu only */
export function canLaunchSelection (cx: TreeContext): boolean {
    const profile = cx.menu.profile()
    return cx.selection.size > 1 && !!profile && cx.selection.isSelected(profile)
}

/** Every selected profile in tree order, a tab each */
export async function launchSelection (cx: TreeContext): Promise<void> {
    cx.menu.close()
    const selected = cx.selection.ids.peek()
    const seen = new Set<string>()
    const profiles: PartialProfile<Profile>[] = []
    for (const group of cx.tree.profileGroups) {
        for (const profile of group.profiles ?? []) {
            if (profile.id && selected.has(profile.id) && !seen.has(profile.id)) {
                seen.add(profile.id)
                profiles.push(profile)
            }
        }
    }
    cx.selection.clear()
    await Promise.all(profiles.map(profile => cx.launcher.launch(profile)))
}

export async function launchGroup (cx: TreeContext, group: TreeGroup): Promise<void> {
    cx.menu.close()
    await cx.launcher.launchAll(group.profiles ?? [], true)
}

/** The menu profile's live tab, for "Go to open tab" */
export function openTab (cx: TreeContext): SSHTabComponent|null {
    const profile = cx.menu.profile()
    return profile ? cx.sessions.liveTabFor(profile) : null
}

export function goToOpenTab (cx: TreeContext): void {
    const tab = openTab(cx)
    cx.menu.close()
    if (tab) {
        focusTab(cx.services.app, tab)
    }
}

export async function moveSelectionHere (cx: TreeContext, group: PartialProfileGroup<ProfileGroup>): Promise<void> {
    cx.menu.close()
    await cx.drop.moveSelection(group)
}

////// TUNNELS //////

/** Port forwarding is SSH only: elsewhere Tabby would ignore the setting */
export function isSshProfileMenu (cx: TreeContext): boolean {
    return cx.menu.profile()?.type === 'ssh'
}

/** The menu profile's tunnels-only connection, for "Disconnect" */
export function hasTunnelSession (cx: TreeContext): boolean {
    const profile = cx.menu.profile()
    return !!profile && cx.sessions.hasTunnelSession(profile.id)
}

/**
 * The plugin's own tunnel editor. It edits the profile's configuration only,
 * which Tabby reads when a session starts; whether a forward is live is
 * asked as it is shown, so the modal follows sessions opening and closing.
 */
export async function openProfileTunnels (cx: TreeContext, profile: PartialProfile<Profile>|null = cx.menu.profile.peek()): Promise<void> {
    cx.menu.close()
    if (!profile) {
        return
    }
    const modal = cx.services.modals.open(TunnelsModal, {
        profile,
        isLive: (forward: ForwardedPortConfig) => cx.sessions.isTunnelLive(forward, profile.id),
        hasLiveSession: () => !!cx.sessions.liveTabFor(profile) || cx.sessions.hasTunnelSession(profile.id),
    }, { size: 'lg' })
    await modal.result.catch(() => null)
}

export async function disconnectTunnelSession (cx: TreeContext, profileId: string|undefined, event?: MouseEvent): Promise<void> {
    event?.preventDefault()
    event?.stopPropagation()
    cx.menu.close()
    if (profileId) {
        await cx.sessions.stopTunnelSession(profileId)
    }
}

////// CREATE, RENAME, DELETE //////

export async function confirmRename (cx: TreeContext): Promise<void> {
    const { services: s, menu } = cx
    const name = menu.input.peek().trim()
    const profile = menu.profile.peek()
    const group = menu.group.peek()
    if (!name) {
        return
    }
    if (profile) {
        // A copy: the row shows the new name from the rebuild
        await s.profiles.writeProfile({ ...structuredClone(profile), name })
    } else if (group) {
        // Never the node itself: writeProfileGroup() would assign its computed fields into the config
        await s.profiles.writeProfileGroup({ id: group.id, name } as PartialProfileGroup<ProfileGroup>)
    } else {
        return
    }
    await s.config.save()
    menu.close()
}

export async function createGroup (cx: TreeContext): Promise<void> {
    const name = cx.menu.input.peek().trim()
    if (!name) {
        return
    }
    const parentGroupId = cx.menu.group.peek()?.id
    await cx.services.profiles.newProfileGroup({ name, parentGroupId } as PartialProfileGroup<ProfileGroup>, { genId: true })
    await cx.services.config.save()
    cx.menu.close()
}

export async function openCreateProfilePicker (cx: TreeContext): Promise<void> {
    cx.menu.mode.set('createProfile')
    cx.menu.builtinTemplatesExpanded.set(false)
    const perProvider = await Promise.all(cx.services.profileProviders.map(async provider => ({
        provider,
        builtins: await provider.getBuiltinProfiles(),
    })))
    cx.menu.templates.set(perProvider.flatMap(({ provider, builtins }) =>
        builtins.filter(p => p.isTemplate).map(template => ({ provider, template }))))
    cx.menu.builtinTemplates.set(perProvider.flatMap(({ provider, builtins }) =>
        builtins.filter(p => isBuiltinFolderProfile(p)).map(template => ({ provider, template }))))
}

export async function pickProfileTemplate (cx: TreeContext, entry: ProfileTemplate): Promise<void> {
    const s = cx.services
    const base = structuredClone(entry.template) as PartialProfile<Profile> & { isTemplate?: boolean, isBuiltin?: boolean, weight?: number }
    delete base.isTemplate
    delete base.isBuiltin
    delete base.weight
    // A built-in's fixed id would survive into the copy
    delete base.id
    base.group = cx.menu.group.peek()?.id
    cx.menu.close()

    const modal = openProfileModal(s.modals, base, entry.provider)
    if (!modal) {
        s.notifications.error(s.translate.instant(PROFILE_MODAL_UNAVAILABLE))
        return
    }
    const result = await modal.result.catch(() => null) as PartialProfile<Profile>|null
    if (!result) {
        return
    }
    result.type = entry.provider.id
    if (!result.name) {
        result.name = entry.provider.getSuggestedName(s.profiles.getConfigProxyForProfile(result)) ?? entry.provider.name
    }
    await s.profiles.newProfile(result)
    await s.config.save()
}

/**
 * Tabby's own edit modal, on a clone: the modal mutates what it is handed,
 * and a cancelled edit must leave the tree and the config alone. A profile
 * with no provider, where Tabby would throw, opens the settings instead.
 */
export async function editProfile (cx: TreeContext, profile?: PartialProfile<Profile>): Promise<void> {
    const s = cx.services
    cx.menu.close()
    if (!profile) {
        return
    }
    const provider = s.profiles.providerForProfile(profile)
    if (!provider) {
        s.notifications.error(s.translate.instant('No provider handles "{name}": opening the settings', { name: profile.name }))
        openSettingsTab(cx, 'profiles')
        return
    }
    const modal = openProfileModal(s.modals, structuredClone(profile), provider)
    if (!modal) {
        s.notifications.error(s.translate.instant(PROFILE_MODAL_UNAVAILABLE))
        return
    }
    const result = await modal.result.catch(() => null) as PartialProfile<Profile>|null
    if (!result) {
        return
    }
    result.type = provider.id
    await s.profiles.writeProfile(result)
    await s.config.save()
}

/**
 * A deep copy in the same folder, below the original (same weight), with
 * its note and tags. A provider's profile loses `isBuiltin` and its
 * provider-named group: the copy is the user's, in "Ungrouped".
 */
export async function duplicateProfile (cx: TreeContext, profile: PartialProfile<Profile>): Promise<void> {
    const s = cx.services
    cx.menu.close()
    const copy = structuredClone(profile) as PartialProfile<Profile> & { isTemplate?: boolean, isBuiltin?: boolean }
    if (copy.isBuiltin) {
        delete copy.group
    }
    delete copy.isTemplate
    delete copy.isBuiltin
    copy.name = copyNameFor(cx, profile)
    // newProfile() mints the id
    await s.profiles.newProfile(copy)
    cx.annotations.copyNote(profile.id, copy.id)
    if (copy.id) {
        cx.annotations.setTags(copy.id, cx.annotations.tagsFor(profile.id))
    }
    await s.config.save()
}

/** "X - Copy", then "X - Copy 2"… against the folder as shown, provider profiles included */
function copyNameFor (cx: TreeContext, profile: PartialProfile<Profile>): string {
    const siblings = cx.tree.snapshot.peek().raw.find(g => g.id === (profile.group ?? 'ungrouped'))?.profiles ?? []
    return nextFreeName(cx.services.translate.instant('{name} - Copy', { name: profile.name ?? '' }), new Set(siblings.map(p => p.name)))
}

/** `base`, else `base 2`, `base 3`… */
export function nextFreeName (base: string, taken: Set<string>): string {
    if (!taken.has(base)) {
        return base
    }
    let n = 2
    while (taken.has(`${base} ${n}`)) {
        n++
    }
    return `${base} ${n}`
}

/**
 * Refuses a folder that still holds anything, counted on the unfiltered
 * snapshot: a folder whose content the workspace hides looks empty, and
 * deleting it surfaced its profiles in "Ungrouped" and orphaned its folders.
 */
export async function deleteGroup (cx: TreeContext, group: TreeGroup): Promise<void> {
    const s = cx.services
    const t = s.translate
    const raw = cx.tree.snapshot.peek().raw
    const childCount = raw.filter(g => g.parentGroupId === group.id).length
    const profileCount = raw.find(g => g.id === group.id)?.profiles?.length ?? 0
    if (childCount || profileCount) {
        const reasons: string[] = []
        if (childCount) {
            reasons.push(t.instant('{count, plural, one {# subfolder} other {# subfolders}}', { count: childCount }))
        }
        if (profileCount) {
            reasons.push(t.instant('{count, plural, one {# profile} other {# profiles}}', { count: profileCount }))
        }
        // Otherwise the refusal of a folder that looks empty reads as a bug
        const visible = (group.children?.length ?? 0) + (group.profiles?.length ?? 0)
        const hint = visible === 0
            ? ' ' + t.instant('This content is hidden in the workspace "{name}".', { name: cx.workspaces.active()?.name ?? t.instant('current') })
            : ''
        s.notifications.error(
            t.instant('Cannot delete "{name}"', { name: group.name }),
            t.instant('This folder still contains {reasons}.{hint} Empty it first.', {
                reasons: reasons.length === 2 ? t.instant('{a} and {b}', { a: reasons[0], b: reasons[1] }) : reasons[0],
                hint,
            }),
        )
        cx.menu.close()
        return
    }
    await s.profiles.deleteProfileGroup(group)
    cx.ids.forget('group', group.id)
    void s.config.save()
    cx.menu.close()
}

export async function deleteProfile (cx: TreeContext, profile: PartialProfile<Profile>): Promise<void> {
    await cx.services.profiles.deleteProfile(profile)
    if (profile.id) {
        cx.ids.forget('profile', profile.id)
    }
    await cx.services.config.save()
    cx.menu.close()
}

////// NOTES, TAGS, ICONS //////

export async function openNoteModal (cx: TreeContext): Promise<void> {
    const profile = cx.menu.profile.peek()
    const group = cx.menu.group.peek()
    const id = profile?.id ?? group?.id
    const name = profile?.name ?? group?.name ?? ''
    cx.menu.close()
    if (!id) {
        return
    }
    const modal = cx.services.modals.open(NoteModal, { targetName: name, text: cx.annotations.noteFor(id) }, { size: 'lg' })
    const text = await modal.result.catch(() => null) as string|null
    if (text === null) {
        return
    }
    cx.annotations.setNote(id, text)
    await cx.services.config.save()
}

/** The save rebuilds the pills and the search */
export async function openTagsModal (cx: TreeContext): Promise<void> {
    const profile = cx.menu.profile.peek()
    cx.menu.close()
    if (!profile?.id) {
        return
    }
    const modal = cx.services.modals.open(TagsModal, { targetName: profile.name ?? '', text: cx.annotations.tagsFor(profile.id).join(', ') })
    const text = await modal.result.catch(() => null) as string|null
    if (text === null) {
        return
    }
    cx.annotations.setTags(profile.id, parseTagsInput(text))
    await cx.services.config.save()
}

/** On the menu's profile, folder or workspace; a profile goes as a copy, which the picker writes */
export async function openIconPicker (cx: TreeContext): Promise<void> {
    const profile = cx.menu.profile.peek()
    const group = cx.menu.group.peek()
    const workspace = cx.menu.workspace.peek()
    cx.menu.close()
    if (!profile && !group && !workspace) {
        return
    }
    const modal = cx.services.modals.open(IconPickerModal, { profile: profile && structuredClone(profile), group, workspace }, { size: 'lg' })
    await modal.result.catch(() => null)
}

////// WORKSPACES //////

export function selectWorkspace (cx: TreeContext, id: string): void {
    cx.workspaces.select(id)
    cx.menu.close()
    cx.menu.switcherOpen.set(false)
    void cx.tree.refresh()
}

export async function createWorkspace (cx: TreeContext): Promise<void> {
    const id = await cx.workspaces.create(cx.menu.input.peek())
    if (id) {
        cx.menu.close()
        selectWorkspace(cx, id)
    }
}

export async function importWorkspace (cx: TreeContext): Promise<void> {
    if (await cx.workspaces.importFromClipboard()) {
        cx.menu.close()
        await cx.tree.refresh()
    }
}

export async function renameWorkspace (cx: TreeContext): Promise<void> {
    const workspace = cx.menu.workspace.peek()
    if (workspace && await cx.workspaces.rename(workspace.id, cx.menu.input.peek())) {
        cx.menu.close()
    }
}

export async function deleteWorkspace (cx: TreeContext): Promise<void> {
    const workspace = cx.menu.workspace.peek()
    if (!workspace) {
        return
    }
    await cx.workspaces.remove(workspace.id)
    cx.menu.close()
    if (cx.workspaces.activeId.peek() === workspace.id) {
        selectWorkspace(cx, 'all')
    }
}

export function copyWorkspace (cx: TreeContext): void {
    const workspace = cx.menu.workspace.peek()
    cx.menu.close()
    if (workspace) {
        cx.workspaces.copy(workspace)
    }
}

/** Null clears it */
export async function setWorkspaceColor (cx: TreeContext, color: string|null): Promise<void> {
    const workspace = cx.menu.workspace.peek()
    if (!workspace) {
        return
    }
    await cx.workspaces.setColor(workspace.id, color)
    cx.menu.close()
}

/** Always the active workspace; not offered on "All" */
export async function hideInWorkspace (cx: TreeContext): Promise<void> {
    if (await cx.workspaces.hide({ profile: cx.menu.profile.peek(), group: cx.menu.group.peek() })) {
        cx.menu.close()
    }
}

////// PINS //////

export function toggleFavorite (cx: TreeContext, profile: PartialProfile<Profile>, event?: Event): void {
    event?.preventDefault()
    event?.stopPropagation()
    if (profile.id) {
        cx.workspaces.toggleFavorite(profile)
        cx.tree.favoritesChanged()
    }
}

export function toggleFavoriteFromMenu (cx: TreeContext, profile: PartialProfile<Profile>): void {
    toggleFavorite(cx, profile)
    cx.menu.close()
}

export function toggleFavoriteGroupFromMenu (cx: TreeContext, group: TreeGroup): void {
    cx.workspaces.toggleFavoriteGroup(group)
    cx.menu.close()
}
