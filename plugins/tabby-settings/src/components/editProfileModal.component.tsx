import { Show, createSignal, onCleanup, untrack } from 'solid-js'
import { dynamic } from '@solidjs/web'
import deepClone from 'clone-deep'
import type { JSX } from '@solidjs/web'
import {
    Button, ConfirmDialog, ConnectableProfileProvider, Input, Label, ModalBody, ModalFooter, ModalHeader, ModalTitle, NativeSelect, ProfilesService, QuickConnectProfileProvider, TAB_COLORS, Toggle, Typeahead, Version, autofocus,
    inputClass, useActiveModal, useService, useTranslate,
    type ConfigProxy, type FullyDefined, type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
    type ProfileProvider, type ProfileSettingsProps, deepEqual,
} from 'tabby-core'
import { IconField } from './iconField.component'
import { FormLine } from './settingsForm'
import './editProfileModal.component.css'

/** What `EditProfileModal` is editing: a profile, global defaults or group defaults */
export type DefaultsMode = 'enabled'|'group'|'disabled'

/** Props of `EditProfileModal` */
export interface EditProfileModalProps<P extends Profile> {
    /** A copy of the profile; the modal edits it in place and closes with it */
    profile: PartialProfile<P>
    profileProvider: ProfileProvider<P>
    /**
     * `disabled`: editing a profile. `enabled`: editing a provider's global
     * defaults. `group`: editing a group's defaults for a provider.
     */
    defaultsMode?: DefaultsMode
}

/** Tab color suggestions for the color field */
export function searchColors (query: string): string[] {
    const q = query.toLowerCase()
    return TAB_COLORS
        .filter(x => !q || x.name.toLowerCase().startsWith(q))
        .map(x => x.value)
        .filter((x): x is string => !!x)
}

export function colorName (value: string): string {
    return TAB_COLORS.find(x => x.value === value)?.name ?? value
}

/**
 * The profile editor (was `EditProfileModalComponent`). Closes with the edited
 * partial profile (provider defaults removed by `__cleanup()`), dismisses on
 * Cancel.
 *
 * **Provider-specific settings slot**: when `profileProvider.settingsComponent`
 * is set, it is rendered in the right-hand column with
 * `ProfileSettingsProps`: `profile` is a live `ConfigProxy` of the profile
 * (reads fall back to provider and group defaults; reading it in JSX is
 * reactive), `update(fn)` applies `fn` to it and re-renders readers (use it
 * for every write, including in-place array/object edits), and `onSave(hook)`
 * registers a hook that runs right before the modal closes with Save, and
 * `markChanged()` flags an edit held outside the profile until then.
 *
 * Escape and outside clicks ask before throwing away a changed profile.
 */
export function EditProfileModal<P extends Profile> (props: EditProfileModalProps<P>): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<PartialProfile<P>>()
    const profilesService = useService(ProfilesService)
    const defaultsMode = untrack(() => props.defaultsMode ?? 'disabled')
    const partialProfile = untrack(() => props.profile)
    const provider = untrack(() => props.profileProvider)
    // A profile gets its id when first saved
    const isNew = !partialProfile.id

    const proxy = profilesService.getConfigProxyForProfile<P>(partialProfile as any, {
        skipGlobalDefaults: defaultsMode === 'enabled',
        skipGroupDefaults: defaultsMode === 'group',
    }) as FullyDefined<P> & ConfigProxy<FullyDefined<P>>
    // Bumped after every `update()`, so in-place edits (arrays, nested
    // objects) re-render readers as well as plain field assignments
    const revision = new Version('edit-profile')
    const profile = (): FullyDefined<P> & ConfigProxy<FullyDefined<P>> => {
        revision.track()
        return proxy
    }
    const update = (fn: (draft: FullyDefined<P>) => void) => {
        fn(proxy)
        revision.bump()
    }
    // Cleaned like the live profile is before comparing, so a field set back to its default compares equal
    const initial = deepClone(partialProfile)
    ;(profilesService.getConfigProxyForProfile<P>(initial as any, {
        skipGlobalDefaults: defaultsMode === 'enabled',
        skipGroupDefaults: defaultsMode === 'group',
    }) as unknown as ConfigProxy<FullyDefined<P>>).__cleanup()
    let changedOutside = false
    const markChanged = () => { changedOutside = true }

    const saveHooks = new Set<() => void>()
    const onSave = (hook: () => void) => {
        saveHooks.add(hook)
        return () => { saveHooks.delete(hook) }
    }

    const [groups, setGroups] = createSignal<PartialProfileGroup<ProfileGroup>[]>([])
    const [profileGroup, setProfileGroup] = createSignal<PartialProfileGroup<ProfileGroup>|undefined>()
    const [groupText, setGroupText] = createSignal('')
    let initialGroupText = ''
    if (defaultsMode === 'disabled') {
        profilesService.getProfileGroups().then(list => {
            setGroups(list)
            const group = list.find(g => g.id === partialProfile.group)
            setProfileGroup(group)
            initialGroupText = group?.name ?? ''
            setGroupText(initialGroupText)
        })
    }

    const isChanged = () => {
        // also turns defaults edited in place into profile values
        proxy.__cleanup()
        return changedOutside || untrack(groupText) !== initialGroupText || !deepEqual(partialProfile, initial)
    }
    const [confirmingDiscard, setConfirmingDiscard] = createSignal(false)
    let answerDiscard: ((discard: boolean) => void)|null = null
    const answer = (discard: boolean) => {
        answerDiscard?.(discard)
        answerDiscard = null
    }
    onCleanup(modal.guardDismiss(() => {
        if (!isChanged()) {
            return true
        }
        setConfirmingDiscard(true)
        return new Promise<boolean>(resolve => { answerDiscard = resolve })
    }))
    onCleanup(() => answer(false))

    const isConnectable = provider instanceof ConnectableProfileProvider
    const canQuickConnect = provider instanceof QuickConnectProfileProvider && defaultsMode === 'disabled'
    const Settings = dynamic(() => provider.settingsComponent as ((p: ProfileSettingsProps<P>) => JSX.Element) | undefined)

    const save = () => {
        update(p => { p.group = profileGroup()?.id ?? '' })
        for (const hook of saveHooks) {
            hook()
        }
        proxy.__cleanup()
        modal.close(partialProfile)
    }

    return <>
        <ModalHeader>
            <Show when={defaultsMode === 'disabled'} fallback={
                <ModalTitle class='tw:text-2xl tw:font-medium'>{t('Defaults for {type}', { type: provider.name })}</ModalTitle>
            }>
                <ModalTitle class='tw:text-2xl tw:font-medium'>
                    {isNew ? provider.newProfileTitle ? t(provider.newProfileTitle) : t('New {type} profile', { type: t(provider.name) }) : profile().name}
                </ModalTitle>
            </Show>
        </ModalHeader>

        <ModalBody class='edit-profile-modal'>
            <div class='tw:grid tw:grid-cols-12 tw:gap-x-6'>
                <div class='tw:col-span-12 tw:lg:col-span-4'>
                    <Show when={defaultsMode === 'disabled'}>
                        <div class='tw:mb-4'>
                            <Label class='tw:block tw:mb-1.5'>{t('Name')}</Label>
                            <Input data-testid='profile-name' ref={autofocus}
                                value={profile().name ?? ''} onInput={e => update(p => { p.name = e.currentTarget.value })} />
                        </div>

                        <div class='tw:mb-4'>
                            <Label class='tw:block tw:mb-1.5'>{t('Group')}</Label>
                            <Typeahead
                                class={inputClass()}
                                placeholder='Ungrouped'
                                value={groupText()}
                                onChange={text => {
                                    // ngbTypeahead `[editable]=false`: only a picked group counts
                                    setGroupText(text)
                                    setProfileGroup(undefined)
                                }}
                                search={q => groups().filter(g => !q || g.name.toLowerCase().includes(q.toLowerCase()))}
                                resultFormatter={g => g.name}
                                onSelectItem={g => setProfileGroup(g)}
                                openOnFocus
                            />
                        </div>

                        <div class='tw:mb-4'>
                            <Label class='tw:block tw:mb-1.5'>{t('Icon')}</Label>
                            <IconField value={profile().icon} color={profile().color} onChange={v => update(p => { p.icon = v })} />
                        </div>
                    </Show>

                    <Show when={canQuickConnect}>
                        <FormLine title={t('Quick connect')} description={t('Leave the host empty and ask for it each time this profile is opened')}>
                            <Toggle checked={!!profile().isQuickConnect} onChange={v => update(p => { p.isQuickConnect = v })} />
                        </FormLine>
                    </Show>

                    <FormLine title={t('Color')} />
                    <div class='tw:flex tw:gap-2'>
                        <Input class='color-picker' type='color'
                            value={/^#[0-9a-f]{6}$/i.test(profile().color ?? '') ? profile().color! : '#000000'}
                            onInput={e => update(p => { p.color = e.currentTarget.value })} />
                        <Typeahead
                            class={inputClass()}
                            placeholder='#000000'
                            value={profile().color ?? ''}
                            onChange={v => update(p => { p.color = v || null })}
                            search={searchColors}
                            resultFormatter={colorName}
                            inputFormatter={x => x}
                        />
                    </div>

                    <FormLine title={t('Disable dynamic tab title')} description={t('Connection name will be used instead')}>
                        <Toggle checked={!!profile().disableDynamicTitle} onChange={v => update(p => { p.disableDynamicTitle = v })} />
                    </FormLine>

                    <FormLine title={t('When a session ends')} description={profile().behaviorOnSessionEnd === 'auto' ? t('Only close the tab when session is explicitly terminated') : undefined}>
                        <NativeSelect onChange={e => update(p => { p.behaviorOnSessionEnd = e.currentTarget.value as any })}>
                            <option value='auto' selected={profile().behaviorOnSessionEnd === 'auto'}>{t('Auto')}</option>
                            <option value='keep' selected={profile().behaviorOnSessionEnd === 'keep'}>{t('Keep')}</option>
                            <Show when={isConnectable}>
                                <option value='reconnect' selected={profile().behaviorOnSessionEnd === 'reconnect'}>{t('Reconnect')}</option>
                            </Show>
                            <option value='close' selected={profile().behaviorOnSessionEnd === 'close'}>{t('Close')}</option>
                        </NativeSelect>
                    </FormLine>

                    <Show when={!profile().isQuickConnect}>
                        <FormLine title={t('Reconnect when Tabby starts')} description={t('If it was open when Tabby closed')}>
                            <Toggle checked={!!profile().reconnectOnStart} onChange={v => update(p => { p.reconnectOnStart = v })} />
                        </FormLine>
                    </Show>

                    <Show when={isConnectable}>
                        <FormLine title={t('Clear terminal after connection')}>
                            <Toggle checked={!!(profile() as any).clearServiceMessagesOnConnect}
                                onChange={v => update(p => { (p as any).clearServiceMessagesOnConnect = v })} />
                        </FormLine>
                    </Show>
                    <div class='tw:mb-6' />
                </div>

                <Show when={provider.settingsComponent}>
                    <div class='profile-settings-slot tw:col-span-12 tw:lg:col-span-8'>
                        <Settings profile={profile()} update={update} onSave={onSave} markChanged={markChanged} />
                    </div>
                </Show>
            </div>
        </ModalBody>

        <ModalFooter>
            <Button data-testid='save-profile' onClick={save}>{t('Save')}</Button>
            <Button variant='outline' onClick={() => modal.dismiss()}>{t('Cancel')}</Button>
        </ModalFooter>

        <ConfirmDialog
            inline
            open={confirmingDiscard()}
            onClose={() => {
                setConfirmingDiscard(false)
                answer(false)
            }}
            destructive
            title={t('Discard the changes?')}
            description={t('The changes to this profile have not been saved.')}
            confirmLabel={t('Discard')}
            cancelLabel={t('Keep editing')}
            onConfirm={() => answer(true)}
        />
    </>
}
