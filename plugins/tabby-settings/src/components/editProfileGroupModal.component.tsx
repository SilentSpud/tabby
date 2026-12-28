import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label, List, ListItem, ModalBody, ModalFooter, ModalHeader, ModalTitle, PlatformService, ProfilesService, TranslateService, Typeahead, Version, autofocus, inputClass,
    useActiveModal, useService, useTranslate,
    type PartialProfileGroup, type Profile, type ProfileGroup, type ProfileProvider,
} from 'tabby-core'
import { IconField } from './iconField.component'
import { colorName, searchColors } from './editProfileModal.component'

/** Props of `EditProfileGroupModal` */
export interface EditProfileGroupModalProps<G extends ProfileGroup> {
    /** A copy of the group; the modal edits it in place */
    group: PartialProfileGroup<G>
    providers: ProfileProvider<Profile>[]
}

/** What `EditProfileGroupModal` closes with */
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
                delete g.defaults?.[provider.id]
            })
        }
    }

    return <>
        <ModalHeader>
            <ModalTitle class='tw:text-2xl tw:font-medium'>{group().name}</ModalTitle>
        </ModalHeader>

        <ModalBody class='edit-profile-modal'>
            <div class='tw:grid tw:grid-cols-12 tw:gap-x-6'>
                <div class='tw:col-span-12 tw:lg:col-span-4'>
                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Name')}</Label>
                        <Input data-testid='group-name' ref={autofocus}
                            value={group().name} onInput={e => update(g => { g.name = e.currentTarget.value })} />
                    </div>

                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Parent Group')}</Label>
                        <Typeahead
                            class={inputClass()}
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

                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Icon')}</Label>
                        <IconField value={group().icon} color={group().color} onChange={v => update(g => { g.icon = v })} />
                    </div>

                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Color')}</Label>
                        <div class='tw:flex tw:gap-2'>
                            <Input class='color-picker' type='color'
                                value={/^#[0-9a-f]{6}$/i.test(group().color ?? '') ? group().color! : '#000000'}
                                onInput={e => update(g => { g.color = e.currentTarget.value })} />
                            <Typeahead
                                class={inputClass()}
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
                    <div class='tw:col-span-12 tw:lg:col-span-8'>
                        <Card class='content-box'>
                            <CardHeader>
                                <CardTitle>{t('Default profile group settings')}</CardTitle>
                                <CardDescription>{t('These apply to all profiles of a given type in this group')}</CardDescription>
                            </CardHeader>
                            <CardContent class='tw:px-1.5 tw:pb-1.5'>
                                <List flush>
                                    <For each={props.providers}>{provider =>
                                        <ListItem action class='tw:h-9 tw:rounded-md tw:py-0' data-provider-id={provider.id}
                                            onClick={() => modal.close({ group: target, provider })}>
                                            {t(provider.name)}
                                            <div class='tw:me-auto' />
                                            <Button variant='ghost' size='icon' class='hover-reveal tw:ms-1' aria-label={t('Restore settings to inherited defaults ?')}
                                                onClick={e => { e.stopPropagation(); deleteDefaults(provider) }}>
                                                <i class='nf nf-fa-trash_arrow_up' />
                                            </Button>
                                        </ListItem>
                                    }</For>
                                </List>
                            </CardContent>
                        </Card>
                    </div>
                </Show>
            </div>
        </ModalBody>

        <ModalFooter>
            <Button data-testid='save-group' onClick={save}>{t('Save')}</Button>
            <Button variant='outline' onClick={() => modal.dismiss()}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
