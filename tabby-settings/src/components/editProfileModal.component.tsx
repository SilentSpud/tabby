import { For, Show, createSignal, untrack } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import {
    ConnectableProfileProvider, ProfilesService, QuickConnectProfileProvider, TAB_COLORS, Toggle, Typeahead, Version, autofocus, tooltip,
    useActiveModal, useService, useTranslate,
    type ConfigProxy, type FullyDefined, type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
    type ProfileProvider, type ProfileSettingsProps,
    ProfileIcon,
} from 'tabby-core'
import { searchIcons } from './icons'
import { FormLine } from './settingsForm'
import './editProfileModal.component.scss'

export type DefaultsMode = 'enabled'|'group'|'disabled'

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
 * [[ProfileSettingsProps]]: `profile` is a live [[ConfigProxy]] of the profile
 * (reads fall back to provider and group defaults; reading it in JSX is
 * reactive), `update(fn)` applies `fn` to it and re-renders readers (use it
 * for every write, including in-place array/object edits), and `onSave(hook)`
 * registers a hook that runs right before the modal closes with Save.
 */
export function EditProfileModal<P extends Profile> (props: EditProfileModalProps<P>): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<PartialProfile<P>>()
    const profilesService = useService(ProfilesService)
    const defaultsMode = untrack(() => props.defaultsMode ?? 'disabled')
    const partialProfile = untrack(() => props.profile)
    const provider = untrack(() => props.profileProvider)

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
    const saveHooks = new Set<() => void>()
    const onSave = (hook: () => void) => {
        saveHooks.add(hook)
        return () => { saveHooks.delete(hook) }
    }

    const [groups, setGroups] = createSignal<PartialProfileGroup<ProfileGroup>[]>([])
    const [profileGroup, setProfileGroup] = createSignal<PartialProfileGroup<ProfileGroup>|undefined>()
    const [groupText, setGroupText] = createSignal('')
    if (defaultsMode === 'disabled') {
        profilesService.getProfileGroups().then(list => {
            setGroups(list)
            const group = list.find(g => g.id === partialProfile.group)
            setProfileGroup(group)
            setGroupText(group?.name ?? '')
        })
    }

    const [iconBrowserOpen, setIconBrowserOpen] = createSignal(false)
    const [iconBrowserSearch, setIconBrowserSearch] = createSignal('')
    const visibleIcons = () => searchIcons(iconBrowserSearch())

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
        <div class='modal-header'>
            <Show when={defaultsMode === 'disabled'} fallback={
                <h3 class='m-0'>{t('Defaults for {type}', { type: provider.name })}</h3>
            }>
                <h3 class='m-0'>{profile().name}</h3>
            </Show>
        </div>

        <div class='modal-body edit-profile-modal'>
            <div class='row'>
                <div class='col-12 col-lg-4'>
                    <Show when={defaultsMode === 'disabled'}>
                        <div class='mb-3'>
                            <label>{t('Name')}</label>
                            <input class='form-control' type='text' data-testid='profile-name' ref={autofocus}
                                value={profile().name ?? ''} onInput={e => update(p => { p.name = e.currentTarget.value })} />
                        </div>

                        <div class='mb-3'>
                            <label>{t('Group')}</label>
                            <Typeahead
                                class='form-control'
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

                        <div class='mb-3'>
                            <label>{t('Icon')}</label>
                            <div class='input-group'>
                                <button type='button' class='input-group-text icon-browser-toggle' ref={tooltip(() => t('Browse icons'))}
                                    onClick={() => setIconBrowserOpen(!iconBrowserOpen())}>
                                    <i class='fas fa-ellipsis-h' />
                                </button>
                                <Typeahead
                                    class='form-control'
                                    value={profile().icon ?? ''}
                                    onChange={v => update(p => { p.icon = v })}
                                    search={term => searchIcons(term, 10)}
                                    renderResult={icon => <><i class={`fa-fw ${icon}`} /><span class='ms-2'>{icon}</span></>}
                                    openOnFocus
                                />
                                <div class='input-group-text'>
                                    <ProfileIcon icon={profile().icon} color={profile().color} />
                                </div>
                            </div>

                            <Show when={iconBrowserOpen()}>
                                <div class='icon-browser'>
                                    <input class='form-control form-control-sm icon-browser-search' type='text' placeholder='Search icons'
                                        value={iconBrowserSearch()} onInput={e => setIconBrowserSearch(e.currentTarget.value)} />
                                    <div class='icon-browser-grid'>
                                        <For each={visibleIcons()}>{icon =>
                                            <button type='button' title={icon}
                                                class={['icon-browser-item', { selected: profile().icon === icon }]}
                                                onClick={() => {
                                                    update(p => { p.icon = icon })
                                                    setIconBrowserOpen(false)
                                                }}>
                                                <i class={`fa-fw ${icon}`} />
                                            </button>
                                        }</For>
                                    </div>
                                </div>
                            </Show>
                        </div>
                    </Show>

                    <Show when={canQuickConnect}>
                        <FormLine title={t('Quick connect')} description={t('Leave the host empty and ask for it each time this profile is opened')}>
                            <Toggle checked={!!profile().isQuickConnect} onChange={v => update(p => { p.isQuickConnect = v })} />
                        </FormLine>
                    </Show>

                    <FormLine title={t('Color')} />
                    <div class='d-flex gap-2'>
                        <input class='form-control color-picker' type='color'
                            value={/^#[0-9a-f]{6}$/i.test(profile().color ?? '') ? profile().color! : '#000000'}
                            onInput={e => update(p => { p.color = e.currentTarget.value })} />
                        <Typeahead
                            class='form-control'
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
                        <select class='form-control' onChange={e => update(p => { p.behaviorOnSessionEnd = e.currentTarget.value as any })}>
                            <option value='auto' selected={profile().behaviorOnSessionEnd === 'auto'}>{t('Auto')}</option>
                            <option value='keep' selected={profile().behaviorOnSessionEnd === 'keep'}>{t('Keep')}</option>
                            <Show when={isConnectable}>
                                <option value='reconnect' selected={profile().behaviorOnSessionEnd === 'reconnect'}>{t('Reconnect')}</option>
                            </Show>
                            <option value='close' selected={profile().behaviorOnSessionEnd === 'close'}>{t('Close')}</option>
                        </select>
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
                    <div class='mb-4' />
                </div>

                <Show when={provider.settingsComponent}>
                    <div class='col-12 col-lg-8 profile-settings-slot'>
                        <Settings profile={profile()} update={update} onSave={onSave} />
                    </div>
                </Show>
            </div>
        </div>

        <div class='modal-footer'>
            <button class='btn btn-primary' data-testid='save-profile' onClick={save}>{t('Save')}</button>
            <button class='btn btn-danger' onClick={() => modal.dismiss()}>{t('Cancel')}</button>
        </div>
    </>
}
