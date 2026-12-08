import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    PlatformService, ProfilesService, TranslateService, Typeahead, Version, autofocus, useActiveModal, useService, useTranslate,
    type PartialProfileGroup, type Profile, type ProfileGroup, type ProfileProvider,
    ProfileIcon,
} from 'tabby-core'
import { searchIcons } from './icons'
import { colorName, searchColors } from './editProfileModal.component'

export interface EditProfileGroupModalProps<G extends ProfileGroup> {
    /** A copy of the group; the modal edits it in place */
    group: PartialProfileGroup<G>
    providers: ProfileProvider<Profile>[]
}

export interface EditProfileGroupModalComponentResult<G extends ProfileGroup> {
    group: PartialProfileGroup<G>
    /** Set when the user chose to edit the group's defaults for this provider */
    provider?: ProfileProvider<Profile>
}

/** Groups that may become `targetId`'s parent: all but itself and its descendants */
export function getValidParents (groups: PartialProfileGroup<ProfileGroup>[], targetId: string): PartialProfileGroup<ProfileGroup>[] {
    const childrenMap = new Map<string | null, string[]>()
    for (const group of groups) {
        const parent = group.parentGroupId ?? null
        if (!childrenMap.has(parent)) {
            childrenMap.set(parent, [])
        }
        childrenMap.get(parent)!.push(group.id)
    }
    const descendants = new Set<string>()
    const stack: string[] = [targetId]
    while (stack.length > 0) {
        const current = stack.pop()!
        for (const child of childrenMap.get(current) ?? []) {
            if (!descendants.has(child)) {
                descendants.add(child)
                stack.push(child)
            }
        }
    }
    return groups.filter(g => g.id !== targetId && !descendants.has(g.id))
}

/** The profile group editor (was `EditProfileGroupModalComponent`) */
export function EditProfileGroupModal<G extends ProfileGroup> (props: EditProfileGroupModalProps<G>): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<EditProfileGroupModalComponentResult<G>>()
    const profilesService = useService(ProfilesService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const target = untrack(() => props.group)
    const revision = new Version('edit-profile-group')
    const group = () => {
        revision.track()
        return target
    }
    const update = (fn: (g: PartialProfileGroup<G>) => void) => {
        fn(target)
        revision.bump()
    }

    const [groups, setGroups] = createSignal<PartialProfileGroup<ProfileGroup>[]>([])
    const [parent, setParent] = createSignal<PartialProfileGroup<ProfileGroup>|undefined>()
    const [parentText, setParentText] = createSignal('')
    profilesService.getProfileGroups().then(list => {
        setGroups(getValidParents(list, target.id))
        const current = list.find(g => g.id === target.parentGroupId)
        setParent(current)
        setParentText(current?.name ?? '')
    })

    const save = async () => {
        target.parentGroupId = parent()?.id
        if (target.id === 'new') {
            await profilesService.newProfileGroup(target, { genId: true })
        }
        modal.close({ group: target })
    }

    const deleteDefaults = async (provider: ProfileProvider<Profile>) => {
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Restore settings to inherited defaults ?'),
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 1,
            cancelId: 1,
        })).response === 0) {
            update(g => {
                // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                delete g.defaults?.[provider.id]
            })
        }
    }

    return <>
        <div class='modal-header'>
            <h3 class='m-0'>{group().name}</h3>
        </div>

        <div class='modal-body edit-profile-modal'>
            <div class='row'>
                <div class='col-12 col-lg-4'>
                    <div class='mb-3'>
                        <label>{t('Name')}</label>
                        <input class='form-control' type='text' data-testid='group-name' ref={autofocus}
                            value={group().name} onInput={e => update(g => { g.name = e.currentTarget.value })} />
                    </div>

                    <div class='mb-3'>
                        <label>{t('Parent Group')}</label>
                        <Typeahead
                            class='form-control'
                            placeholder='Ungrouped'
                            value={parentText()}
                            onChange={text => {
                                setParentText(text)
                                setParent(undefined)
                            }}
                            search={q => groups().filter(g => !q || g.name.toLowerCase().includes(q.toLowerCase()))}
                            resultFormatter={g => g.name}
                            onSelectItem={g => setParent(g)}
                            openOnFocus
                        />
                    </div>

                    <div class='mb-3'>
                        <label>{t('Icon')}</label>
                        <div class='input-group'>
                            <Typeahead
                                class='form-control'
                                value={group().icon ?? ''}
                                onChange={v => update(g => { g.icon = v })}
                                search={term => searchIcons(term, 10)}
                                renderResult={icon => <><i class={`fa-fw ${icon}`} /><span class='ms-2'>{icon}</span></>}
                                openOnFocus
                            />
                            <div class='input-group-text'>
                                <ProfileIcon icon={group().icon} color={group().color} />
                            </div>
                        </div>
                    </div>

                    <div class='mb-3'>
                        <label>{t('Color')}</label>
                        <div class='input-group'>
                            <input class='form-control color-picker' type='color'
                                value={/^#[0-9a-f]{6}$/i.test(group().color ?? '') ? group().color! : '#000000'}
                                onInput={e => update(g => { g.color = e.currentTarget.value })} />
                            <Typeahead
                                class='form-control'
                                value={group().color ?? ''}
                                onChange={v => update(g => { g.color = v || undefined })}
                                search={searchColors}
                                resultFormatter={colorName}
                                inputFormatter={x => x}
                            />
                        </div>
                    </div>
                </div>

                <Show when={props.providers.length !== 0}>
                    <div class='col-12 col-lg-8'>
                        <div class='form-line content-box'>
                            <div class='header'>
                                <div class='title'>{t('Default profile group settings')}</div>
                                <div class='description'>{t('These apply to all profiles of a given type in this group')}</div>
                            </div>
                        </div>
                        <div class='list-group mt-3 mb-3 content-box'>
                            <For each={props.providers}>{provider =>
                                <a class='list-group-item list-group-item-action d-flex align-items-center'
                                    onClick={() => modal.close({ group: target, provider })}>
                                    {t(provider.name)}
                                    <div class='me-auto' />
                                    <button class='btn btn-link hover-reveal ms-1' aria-label={t('Restore settings to inherited defaults ?')}
                                        onClick={e => { e.stopPropagation(); deleteDefaults(provider) }}>
                                        <i class='fas fa-trash-arrow-up' />
                                    </button>
                                </a>
                            }</For>
                        </div>
                    </div>
                </Show>
            </div>
        </div>

        <div class='modal-footer'>
            <button class='btn btn-primary' data-testid='save-group' onClick={save}>{t('Save')}</button>
            <button class='btn btn-danger' onClick={() => modal.dismiss()}>{t('Cancel')}</button>
        </div>
    </>
}
