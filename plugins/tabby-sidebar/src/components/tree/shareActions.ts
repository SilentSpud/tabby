import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import { buildPayload, countPayload, describePurge, isEmptyReport, parsePayload, PurgeLevel, PurgeReport, SharedGroup } from '../../groupShare'
import { PasteGroupModal, PasteResolution } from '../pasteGroupModal.component.tsx'
import type { TreeContext } from './context'
import { nextFreeName } from './menuActions'

/** `describePurge()`'s clauses, translated; empty when nothing was taken out */
function purgeText (cx: TreeContext, report: PurgeReport): string {
    return describePurge(report).map(part => cx.services.tMsg(part)).join(', ')
}

/**
 * "Copy the structure (JSON)" and "Copy without credentials": the level
 * belongs to the gesture, not to a setting. Reads the unfiltered snapshot,
 * or a folder half-hidden in the workspace would export as half a folder.
 */
export async function copyGroupStructure (cx: TreeContext, level: PurgeLevel): Promise<void> {
    const s = cx.services
    const group = cx.menu.group.peek()
    cx.menu.close()
    if (!group) {
        return
    }
    // Tags and notes leave only while they are shown
    const payload = buildPayload(group, cx.tree.snapshot.peek().raw, level,
        cx.settings.showTags ? s.config.store.sidebarPlus?.profileTags ?? {} : {},
        cx.settings.showNotes ? s.config.store.sidebarPlus?.profileNotes ?? {} : {})
    s.platform.setClipboard({ text: JSON.stringify(payload, null, 2) })

    const { folders, profiles } = countPayload(payload.group)
    const purged = purgeText(cx, payload.removed)
    s.notices.notice(
        s.translate.instant(
            'Folder "{name}" copied: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.',
            { name: group.name ?? '', folders, profiles },
        ),
        purged ? s.translate.instant('Removed: {purged}.', { purged }) : undefined,
    )
}

/**
 * "Paste the folder", at the root. `parsePayload()` purges again on the way
 * in: the JSON is clipboard text, and its own account of what it removed is
 * worth nothing.
 */
export async function pasteGroup (cx: TreeContext): Promise<void> {
    const s = cx.services
    const t = s.translate
    cx.menu.close()
    const { payload, error } = parsePayload(await s.platform.readClipboard())
    if (!payload) {
        s.notices.error(error ? s.tMsg(error) : t.instant('The clipboard does not hold a shared folder.'))
        return
    }

    const name = payload.group.name?.trim() || t.instant('Pasted folder')
    const { folders, profiles } = countPayload(payload.group)
    const purged = purgeText(cx, payload.removed)

    // Unfiltered: a folder hidden in the workspace still takes its name
    const collision = cx.tree.snapshot.peek().raw.find(g => !g.parentGroupId && g.name === name)
    let target: string|null = null
    let finalName = name

    if (collision) {
        const modal = s.modals.open(PasteGroupModal, {
            groupName: name,
            folders,
            profiles,
            suffixedName: rootCopyName(cx, name),
            purged,
        })
        const resolution = await modal.result.catch(() => null) as PasteResolution|null
        if (!resolution) {
            return
        }
        if (resolution === 'merge') {
            target = collision.id
        } else {
            finalName = rootCopyName(cx, name)
        }
    }

    const created = await applySharedGroup(cx, payload.group, finalName, target, undefined)
    await s.config.save()

    // Said now: such a profile looks like any other and fails only when launched
    const unknown = created.types.filter(type => !s.profileProviders.some(p => p.id === type))
    s.notices.notice(
        t.instant(
            'Folder "{name}" pasted: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.',
            { name: finalName, folders: created.folders, profiles: created.profiles },
        ),
        [
            purged ? t.instant('Removed at export: {purged}. To be re-entered.', { purged }) : '',
            unknown.length ? t.instant(
                '{count, plural, one {Profile type not installed} other {Profile types not installed}}: {list}.',
                { count: unknown.length, list: [...new Set(unknown)].join(', ') },
            ) : '',
        ].filter(Boolean).join(' ') || undefined,
    )

    // The paste is fine, but the JSON was not what its header claimed
    if (!isEmptyReport(payload.strippedOnImport)) {
        s.notices.error(
            t.instant('This JSON still carried secrets its own header declared removed.'),
            t.instant('Removed at paste: {purged}.', { purged: purgeText(cx, payload.strippedOnImport!) }),
        )
    }
}

/**
 * One shared folder and everything under it. `target` is set when merging:
 * the contents land in that existing folder. A sub-folder colliding inside a
 * merge is created alongside, as the modal says.
 */
async function applySharedGroup (
    cx: TreeContext,
    shared: SharedGroup,
    name: string,
    target: string|null,
    parentGroupId: string|undefined,
): Promise<{ folders: number, profiles: number, types: string[] }> {
    const s = cx.services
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
        await s.profiles.newProfileGroup(group, { genId: true })
        groupId = group.id
        folders = 1
    }

    let profiles = 0
    const types: string[] = []
    for (const shape of shared.profiles) {
        // Rebuilt, never spread from the clipboard; newProfile() mints the id
        const profile = {
            name: shape.name || s.translate.instant('Profile'),
            type: shape.type,
            icon: shape.icon,
            color: shape.color,
            weight: shape.weight,
            options: shape.options ?? {},
            group: groupId,
        } as PartialProfile<Profile>
        await s.profiles.newProfile(profile)
        if (shape.tags?.length && profile.id) {
            cx.annotations.setTags(profile.id, shape.tags)
        }
        if (shape.note && profile.id) {
            cx.annotations.setNote(profile.id, shape.note)
        }
        profiles++
        if (shape.type) {
            types.push(shape.type)
        }
    }

    for (const child of shared.children) {
        const sub = await applySharedGroup(cx, child, child.name?.trim() || s.translate.instant('Folder'), null, groupId)
        folders += sub.folders
        profiles += sub.profiles
        types.push(...sub.types)
    }

    return { folders, profiles, types }
}

/** Named like a duplicated profile, among the root folders */
function rootCopyName (cx: TreeContext, name: string): string {
    const taken = new Set(cx.tree.snapshot.peek().raw.filter(g => !g.parentGroupId).map(g => g.name))
    return nextFreeName(cx.services.translate.instant('{name} - Copy', { name }), taken)
}
