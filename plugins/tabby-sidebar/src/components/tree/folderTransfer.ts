import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import { readProfileGroups } from '../../profileGroups'
import { FolderTransferDestination, FolderTransferModal } from '../folderTransferModal.component.tsx'
import type { TreeContext } from './context'
import { nextFreeName } from './menuActions'

type Groups = PartialProfileGroup<ProfileGroup>[]

/** From the unfiltered groups: a move or copy must never omit what the workspace hides */
function folderPath (cx: TreeContext, group: PartialProfileGroup<ProfileGroup>, all: Groups): string {
    const byId = new Map(all.map(item => [item.id, item]))
    const parts: string[] = []
    const seen = new Set<string>()
    let current: PartialProfileGroup<ProfileGroup>|undefined = group
    while (current && !seen.has(current.id)) {
        parts.push(current.name || cx.services.translate.instant('Folder'))
        seen.add(current.id)
        current = current.parentGroupId ? byId.get(current.parentGroupId) : undefined
    }
    return parts.reverse().join(' / ')
}

function insideFolder (candidateId: string, sourceId: string, all: Groups): boolean {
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
 * The menu's Move/Copy: a destination from a list, confirmed before any
 * write. Works without a precise drag, and from the keyboard.
 */
export async function openFolderTransfer (cx: TreeContext, action: 'move'|'copy'): Promise<void> {
    const s = cx.services
    const t = s.translate
    const selected = cx.menu.group.peek()
    cx.menu.close()
    if (!selected?.editable) {
        return
    }

    const all = await readProfileGroups(s.profiles, s.config)
    const source = all.find(group => group.id === selected.id)
    if (!source?.editable) {
        s.notices.error(t.instant('The folder is no longer available.'))
        return
    }

    const candidates: FolderTransferDestination[] = [
        { id: null, value: 'root', label: t.instant('Top level (no folder)') },
        ...all.filter(group => group.editable && !insideFolder(group.id, source.id, all))
            .map(group => ({ id: group.id, value: group.id, label: folderPath(cx, group, all) }))
            .sort((a, b) => a.label.localeCompare(b.label)),
    ].filter(destination => action === 'copy' || destination.id !== (source.parentGroupId ?? null))

    if (!candidates.length) {
        s.notices.notice(t.instant('No other destination is available.'))
        return
    }

    // A move preselects nothing, so a reflex Enter cannot send the folder away; a copy keeps its parent
    const preferred = action === 'copy' ? (source.parentGroupId ?? 'root') : ''
    const modal = s.modals.open(FolderTransferModal, {
        action,
        sourceName: source.name ?? '',
        destinations: candidates,
        selectedDestination: candidates.some(destination => destination.value === preferred) ? preferred : '',
    })

    const selectedDestination = await modal.result.catch(() => null) as FolderTransferDestination|null
    if (!selectedDestination) {
        return
    }

    // Again: the folder may have been renamed, deleted or moved while the modal was open
    const fresh = await readProfileGroups(s.profiles, s.config)
    const current = fresh.find(group => group.id === source.id)
    const destinationId = selectedDestination.id
    const destination = destinationId === null ? null : fresh.find(group => group.id === destinationId && group.editable)
    if (!current?.editable || (destinationId !== null && !destination)
        || !candidates.some(candidate => candidate.id === destinationId)
        || insideFolder(destinationId ?? '', current?.id ?? '', fresh)
        || (action === 'move' && destinationId === (current.parentGroupId ?? null))) {
        s.notices.error(t.instant('The selected folder or destination is no longer available.'))
        return
    }

    try {
        if (action === 'move') {
            // The drop's recreate path: writing parentGroupId corrupts the groups
            const id = await cx.drop.reparentGroup(current.id, { name: current.name, icon: current.icon, color: current.color }, destinationId, fresh)
            placeGroupInOrders(cx, id, destinationId)
        } else {
            const taken = new Set(fresh.filter(group => (group.parentGroupId ?? null) === destinationId).map(group => group.name))
            const name = nextFreeName(t.instant('{name} - Copy', { name: current.name }), taken)
            const groupIds = new Map<string, string>()
            const profileIds = new Map<string, string>()
            const id = await cloneGroupTo(cx, current.id, destinationId, name, fresh, groupIds, profileIds)
            copyFolderOrders(cx, groupIds, profileIds)
            placeGroupInOrders(cx, id, destinationId)
        }
        await s.config.save()
        const where = destination?.name ?? t.instant('Top level (no folder)')
        s.notices.notice(action === 'move'
            ? t.instant('Folder "{name}" moved to "{destination}".', { name: current.name, destination: where })
            : t.instant('Folder "{name}" copied to "{destination}".', { name: current.name, destination: where }))
    } catch (error) {
        // Partial writes are kept, as on a failed drop
        try {
            await s.config.save()
        } catch (saveError) {
            console.error('[sidebarPlus] could not save after folder transfer error', saveError)
        }
        console.error('[sidebarPlus] folder transfer failed', error)
        s.notices.error(
            action === 'move'
                ? t.instant('Could not move folder "{name}".', { name: current.name })
                : t.instant('Could not copy folder "{name}".', { name: current.name }),
            t.instant('Some changes may already be saved; check the destination.') + ' ' + String(error),
        )
    }
}

/**
 * The profiles' real data, options and folder defaults included, unlike
 * the clipboard share, which strips credentials. Every copy gets a new id.
 */
async function cloneGroupTo (
    cx: TreeContext,
    sourceId: string,
    parentId: string|null,
    name: string,
    all: Groups,
    groupIds: Map<string, string>,
    profileIds: Map<string, string>,
): Promise<string> {
    const s = cx.services
    const original = all.find(group => group.id === sourceId)
    if (!original?.editable) {
        throw new Error('Source folder not found or not editable')
    }
    const { id: _oldId, profiles: _profiles, children: _children, ...fields } =
        structuredClone(original) as PartialProfileGroup<ProfileGroup> & { children?: unknown }
    const copy = { ...fields, id: '', name, parentGroupId: parentId ?? undefined } as PartialProfileGroup<ProfileGroup>
    await s.profiles.newProfileGroup(copy, { genId: true })
    if (!copy.id || copy.id === original.id) {
        throw new Error('Copying the folder did not generate a new id')
    }
    groupIds.set(original.id, copy.id)
    cx.annotations.copyNote(original.id, copy.id)
    s.snippets.copy(original.id, copy.id)

    for (const profile of original.profiles ?? []) {
        if (profile.isTemplate || (profile as PartialProfile<Profile> & { isBuiltin?: boolean }).isBuiltin) {
            continue
        }
        const duplicated = structuredClone(profile) as PartialProfile<Profile> & { isTemplate?: boolean, isBuiltin?: boolean }
        delete duplicated.isTemplate
        delete duplicated.isBuiltin
        delete duplicated.id
        duplicated.group = copy.id
        await s.profiles.newProfile(duplicated)
        if (!duplicated.id || duplicated.id === profile.id) {
            throw new Error('Copying a profile did not generate a new id')
        }
        cx.annotations.copyNote(profile.id, duplicated.id)
        cx.annotations.setTags(duplicated.id, cx.annotations.tagsFor(profile.id))
        if (profile.id) {
            profileIds.set(profile.id, duplicated.id)
            s.snippets.copy(profile.id, duplicated.id)
        }
    }
    for (const child of all.filter(group => group.parentGroupId === original.id)) {
        await cloneGroupTo(cx, child.id, copy.id, child.name, all, groupIds, profileIds)
    }
    return copy.id
}

/**
 * The copied subtree keeps its sibling orders, in "All" and in every
 * workspace, under the new ids. Hiding and pins are not copied: new
 * folders start visible.
 */
function copyFolderOrders (cx: TreeContext, groupIds: Map<string, string>, profileIds: Map<string, string>): void {
    const config = cx.services.config
    config.store.sidebarPlus ??= {}
    const copyOrders = (source: Record<string, string[]>|undefined, childIds: Map<string, string>): Record<string, string[]> => {
        const copied = { ...(source ?? {}) }
        for (const [oldGroupId, newGroupId] of groupIds) {
            if (source?.[oldGroupId]) {
                copied[newGroupId] = source[oldGroupId].map(oldChildId => childIds.get(oldChildId)).filter((id): id is string => !!id)
            }
        }
        return copied
    }
    const settings = config.store.sidebarPlus
    settings.groupOrder = copyOrders(settings.groupOrder, groupIds)
    const workspaces: SidebarWorkspace[] = settings.workspaces ?? []
    for (const workspace of workspaces) {
        workspace.groupOrder = copyOrders(workspace.groupOrder, groupIds)
        workspace.profileOrder = copyOrders(workspace.profileOrder, profileIds)
    }
    settings.workspaces = workspaces
}

/** First among its new siblings everywhere; dropped from every other order, where migration left it */
function placeGroupInOrders (cx: TreeContext, groupId: string, parentId: string|null): void {
    const config = cx.services.config
    config.store.sidebarPlus ??= {}
    const place = (order: Record<string, string[]>|undefined): Record<string, string[]> => {
        const updated: Record<string, string[]> = {}
        for (const [key, ids] of Object.entries(order ?? {})) {
            updated[key] = ids.filter(id => id !== groupId)
        }
        const key = parentId ?? 'root'
        updated[key] = [groupId, ...(updated[key] ?? [])]
        return updated
    }
    const settings = config.store.sidebarPlus
    settings.groupOrder = place(settings.groupOrder)
    const workspaces: SidebarWorkspace[] = settings.workspaces ?? []
    for (const workspace of workspaces) {
        workspace.groupOrder = place(workspace.groupOrder)
    }
    settings.workspaces = workspaces
}
