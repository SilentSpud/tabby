import deepClone from 'clone-deep'
import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    ConfigService, Dropdown, HostAppService, ModalService, Nav, Platform, PlatformService, ProfileProvider, ProfilesService,
    QuickConnectProfileProvider, SelectorService, Toggle, TranslateService, useService, useServices, useSubscription,
    useTranslate, _,
    type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
} from 'tabby-core'
import { EditProfileModal, type DefaultsMode } from './editProfileModal.component'
import { EditProfileGroupModal, type EditProfileGroupModalComponentResult } from './editProfileGroupModal.component'
import { ProfileIcon } from './profileIcon'
import { FormLine, numberValue } from './settingsForm'
import './profilesSettingsTab.component.scss'

_('Filter')
_('Ungrouped')

export interface CollapsableProfileGroup extends ProfileGroup {
    collapsed: boolean
    children: PartialProfileGroup<CollapsableProfileGroup>[]
}

const COLLAPSE_KEY = 'profileGroupCollapsed'

function readCollapsed (): Record<string, boolean> {
    try {
        return JSON.parse(window.localStorage[COLLAPSE_KEY] ?? '{}')
    } catch {
        return {}
    }
}

function collapsableIntoPartialProfileGroup (group: PartialProfileGroup<CollapsableProfileGroup>): PartialProfileGroup<ProfileGroup> {
    const g: any = { ...group }
    delete g.collapsed
    delete g.children
    return g
}

/** Sort order of the group list: ungrouped first, then user groups by name, then built-in/read-only groups */
export function sortProfileGroups<G extends PartialProfileGroup<ProfileGroup>> (groups: G[]): G[] {
    const result = [...groups]
    result.sort((a, b) => a.name.localeCompare(b.name))
    result.sort((a, b) => (a.id === 'built-in' || !a.editable ? 1 : 0) - (b.id === 'built-in' || !b.editable ? 1 : 0))
    result.sort((a, b) => (a.id === 'ungrouped' ? 0 : 1) - (b.id === 'ungrouped' ? 0 : 1))
    return result
}

const TYPE_COLORS: Record<string, string> = {
    ssh: 'secondary',
    serial: 'success',
    telnet: 'info',
    'split-layout': 'primary',
}

/**
 * Opens the profile editor; resolves with the edited partial profile (typed
 * with the provider's id) or `null` when cancelled.
 */
export async function showProfileEditModal (
    modals: ModalService,
    profilesService: ProfilesService,
    profile: PartialProfile<Profile>,
    options: { provider?: ProfileProvider<Profile>, defaultsMode?: DefaultsMode, clone?: boolean } = {},
): Promise<PartialProfile<Profile>|null> {
    const provider = options.provider ?? profilesService.providerForProfile(profile)
    if (!provider) {
        throw new Error('Cannot edit a profile without a provider')
    }
    const result = await modals.open<any, PartialProfile<Profile>>(EditProfileModal, {
        profile: options.clone === false ? profile : deepClone(profile),
        profileProvider: provider,
        defaultsMode: options.defaultsMode ?? 'disabled',
    }, { size: 'lg' }).result.catch(() => null)
    if (!result) {
        return null
    }
    result.type = provider.id
    return result
}

/** "Profiles & connections" settings page (was `ProfilesSettingsTabComponent`) */
export function ProfilesSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const profilesService = useService(ProfilesService)
    const selector = useService(SelectorService)
    const modals = useService(ModalService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const profileProviders = [...useServices(ProfileProvider)].sort((a, b) => a.name.localeCompare(b.name))

    const [builtinProfiles, setBuiltinProfiles] = createSignal<PartialProfile<Profile>[]>([])
    const [customProfiles, setCustomProfiles] = createSignal<PartialProfile<Profile>[]>([])
    const [rootGroups, setRootGroups] = createSignal<PartialProfileGroup<CollapsableProfileGroup>[]>([])
    const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>(readCollapsed())
    const [filter, setFilter] = createSignal('')
    const [descriptions, setDescriptions] = createSignal(new Map<string, string|null>())

    const refreshProfiles = async () => {
        const allProfiles = await profilesService.getProfiles()
        setBuiltinProfiles(allProfiles.filter(x => x.isBuiltin && !x.isTemplate))
        setCustomProfiles(allProfiles.filter(x => !x.isBuiltin))
        const cache = new Map<string, string|null>()
        for (const p of allProfiles) {
            if (p.id) {
                cache.set(p.id, profilesService.getDescription(p))
            }
        }
        setDescriptions(cache)
    }

    const refreshProfileGroups = async () => {
        const groups = sortProfileGroups(await profilesService.getProfileGroups({ includeNonUserGroup: true, includeProfiles: true }))
        const state = readCollapsed()
        const collapsable = groups.map(g => ({ ...g, collapsed: state[g.id] ?? false })) as PartialProfileGroup<CollapsableProfileGroup>[]
        setRootGroups(profilesService.buildGroupTree(collapsable) as PartialProfileGroup<CollapsableProfileGroup>[])
    }

    const refresh = async () => {
        await refreshProfileGroups()
        await refreshProfiles()
    }
    refresh()
    useSubscription(config.changed$, () => refresh())

    const getDescription = (profile: PartialProfile<Profile>): string|null => {
        if (profile.id) {
            return descriptions().get(profile.id) ?? null
        }
        return profilesService.getDescription(profile)
    }

    const isProfileVisible = (profile: PartialProfile<Profile>) => {
        const q = filter().toLowerCase()
        return !q || (profile.name + '$' + (getDescription(profile) ?? '')).toLowerCase().includes(q)
    }

    const isProfileBlacklisted = (profile: PartialProfile<Profile>) => !!profile.id && config.store.profileBlacklist.includes(profile.id)

    const getTypeLabel = (profile: PartialProfile<Profile>) => {
        const name = profilesService.providerForProfile(profile)?.name
        if (name === 'Local terminal') {
            return ''
        }
        return name ? t(name) : t('Unknown')
    }

    const getTypeColorClass = (profile: PartialProfile<Profile>) =>
        TYPE_COLORS[profilesService.providerForProfile(profile)?.id ?? ''] ?? 'warning'

    const confirmDelete = async (message: string) => (await platform.showMessageBox({
        type: 'warning',
        message,
        buttons: [translate.instant('Delete'), translate.instant('Keep')],
        defaultId: 1,
        cancelId: 1,
    })).response === 0

    const launchProfile = (profile: PartialProfile<Profile>) => profilesService.openNewTabForProfile(profile)

    const newProfile = async (base?: PartialProfile<Profile>) => {
        if (!base) {
            const profiles = (await profilesService.getProfiles()).filter(x => !isProfileBlacklisted(x))
            base = await selector.show(
                translate.instant('Select a base profile to use as a template'),
                profiles.map(p => ({
                    icon: p.icon ?? undefined,
                    description: profilesService.getDescription(p) ?? undefined,
                    name: p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name,
                    group: p.isTemplate ? translate.instant('Template') : translate.instant('Duplicate an existing profile'),
                    result: p,
                    weight: p.isTemplate ? 0 : 1,
                })),
            ).catch(() => undefined)
            if (!base) {
                return
            }
        }
        const baseProfile: PartialProfile<Profile> = deepClone(base)
        delete baseProfile.id
        if (base.isTemplate) {
            baseProfile.name = ''
        } else if (!base.isBuiltin) {
            baseProfile.name = translate.instant('{name} copy', base)
        }
        baseProfile.isBuiltin = false
        baseProfile.isTemplate = false
        const result = await showProfileEditModal(modals, profilesService, baseProfile, { clone: false })
        if (!result) {
            return
        }
        if (!result.name) {
            const cfgProxy = profilesService.getConfigProxyForProfile(result)
            result.name = profilesService.providerForProfile(result)?.getSuggestedName(cfgProxy) ?? translate.instant('{name} copy', base)
        }
        await profilesService.newProfile(result)
        await config.save()
    }

    const editProfile = async (profile: PartialProfile<Profile>) => {
        const result = await showProfileEditModal(modals, profilesService, profile)
        if (!result) {
            return
        }
        await profilesService.writeProfile(result)
        await config.save()
    }

    const deleteProfile = async (profile: PartialProfile<Profile>) => {
        if (await confirmDelete(translate.instant('Delete "{name}"?', profile))) {
            await profilesService.deleteProfile(profile)
            await config.save()
        }
    }

    /** Edits a provider's defaults inside `model` (replaced in place); true when saved */
    const editDefaultsModel = async (model: any, provider: ProfileProvider<Profile>, defaultsMode: DefaultsMode): Promise<boolean> => {
        model.type = provider.id
        const result = await showProfileEditModal(modals, profilesService, Object.assign({}, model), { provider, defaultsMode, clone: false })
        if (!result) {
            return false
        }
        for (const k in model) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete model[k]
        }
        Object.assign(model, result)
        return true
    }

    const showProfileGroupEditModal = async (group: PartialProfileGroup<CollapsableProfileGroup>): Promise<PartialProfileGroup<CollapsableProfileGroup>|null> => {
        const result = await modals.open<any, EditProfileGroupModalComponentResult<CollapsableProfileGroup>>(EditProfileGroupModal, {
            group: deepClone(group),
            providers: profileProviders,
        }, { size: 'lg' }).result.catch(() => null)
        if (!result) {
            return null
        }
        if (result.provider) {
            const edited = result.group
            const model = edited.defaults?.[result.provider.id] ?? {}
            if (await editDefaultsModel(model, result.provider, 'group')) {
                edited.defaults ??= {}
                edited.defaults[result.provider.id] = model
            }
            return showProfileGroupEditModal(edited)
        }
        return result.group
    }

    const editProfileGroup = async (group: PartialProfileGroup<CollapsableProfileGroup>) => {
        const result = await showProfileGroupEditModal(group)
        if (!result) {
            return
        }
        await profilesService.writeProfileGroup(collapsableIntoPartialProfileGroup(result))
        await config.save()
    }

    const newProfileGroup = () => editProfileGroup({ id: 'new', name: '', icon: 'far fa-folder' })

    const deleteProfileGroup = async (group: PartialProfileGroup<ProfileGroup>) => {
        if (!await confirmDelete(translate.instant('Delete "{name}"?', group))) {
            return
        }
        let deleteProfiles = false
        if ((group.profiles?.length ?? 0) > 0 && (await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Delete the group\'s profiles?'),
            buttons: [translate.instant('Move to "Ungrouped"'), translate.instant('Delete')],
            defaultId: 0,
            cancelId: 0,
        })).response !== 0) {
            deleteProfiles = true
        }
        await profilesService.deleteProfileGroup(group, { deleteProfiles })
        await config.save()
    }

    const toggleGroupCollapse = (group: PartialProfileGroup<CollapsableProfileGroup>) => {
        const state = { ...readCollapsed(), [group.id]: !isCollapsed(group) }
        window.localStorage[COLLAPSE_KEY] = JSON.stringify(state)
        setCollapsed(state)
    }
    const isCollapsed = (group: PartialProfileGroup<CollapsableProfileGroup>) => collapsed()[group.id] ?? false

    const editDefaults = async (provider: ProfileProvider<Profile>) => {
        const model = profilesService.getProviderDefaults(provider)
        if (await editDefaultsModel(model, provider, 'enabled')) {
            profilesService.setProviderDefaults(provider, model)
            await config.save()
        }
    }

    const deleteDefaults = async (provider: ProfileProvider<Profile>) => {
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Restore settings to defaults ?'),
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 1,
            cancelId: 1,
        })).response === 0) {
            profilesService.setProviderDefaults(provider, {})
            await config.save()
        }
    }

    const setBlacklisted = (profile: PartialProfile<Profile>, hidden: boolean) => {
        config.store.profileBlacklist = hidden
            ? [...config.store.profileBlacklist, profile.id]
            : config.store.profileBlacklist.filter(x => x !== profile.id)
        config.save()
    }

    const quickConnectProviders = profileProviders.filter(x => x instanceof QuickConnectProfileProvider)

    const ProfileRow = (rowProps: { profile: PartialProfile<Profile> }): JSX.Element => {
        const profile = rowProps.profile
        return <div
            class={['collapse-item d-flex align-items-center p-1 ps-4', { 'list-group-item-action': !profile.isBuiltin }]}
            data-profile-id={profile.id}
            onClick={() => { if (!profile.isBuiltin) editProfile(profile) }}
        >
            <ProfileIcon class='ms-1' icon={profile.icon} color={profile.color} />
            <span class='ms-3 no-wrap'>{profile.name}</span>
            <div class='text-muted no-wrap ms-2'>{getDescription(profile)}</div>
            <div class='me-auto' />
            <Show when={!profile.isTemplate}>
                <button class='btn btn-link hover-reveal ms-1' aria-label={t('Launch')} onClick={e => { e.stopPropagation(); launchProfile(profile) }}>
                    <i class='fas fa-play' />
                </button>
            </Show>
            <div class='ms-1 hover-reveal' onClick={e => e.stopPropagation()}>
                <Dropdown placement='bottom-end'>
                    <Dropdown.Toggle class='btn btn-link ms-1' aria-label={t('Options')}>
                        <i class='fas fa-fw fa-ellipsis-vertical' />
                    </Dropdown.Toggle>
                    <Dropdown.Menu>
                        <Dropdown.Item onSelect={() => newProfile(profile)}>
                            <i class='fas fa-fw fa-copy' />
                            <span>{t('Duplicate')}</span>
                        </Dropdown.Item>
                        <Show when={profile.id && !isProfileBlacklisted(profile)}>
                            <Dropdown.Item onSelect={() => setBlacklisted(profile, true)}>
                                <i class='fas fa-fw fa-eye-slash' />
                                <span>{t('Hide')}</span>
                            </Dropdown.Item>
                        </Show>
                        <Show when={profile.id && isProfileBlacklisted(profile)}>
                            <Dropdown.Item onSelect={() => setBlacklisted(profile, false)}>
                                <i class='fas fa-fw fa-eye' />
                                <span>{t('Show')}</span>
                            </Dropdown.Item>
                        </Show>
                        <Show when={!profile.isBuiltin}>
                            <Dropdown.Item onSelect={() => deleteProfile(profile)}>
                                <i class='fas fa-fw fa-trash-alt' />
                                <span>{t('Delete')}</span>
                            </Dropdown.Item>
                        </Show>
                    </Dropdown.Menu>
                </Dropdown>
            </div>
            <div class={`ms-1 badge text-bg-${getTypeColorClass(profile)}`}>{getTypeLabel(profile)}</div>
            <Show when={isProfileBlacklisted(profile)}>
                <div class='ms-1 text-danger fas fa-eye-slash' />
            </Show>
        </div>
    }

    const GroupNode = (nodeProps: { group: PartialProfileGroup<CollapsableProfileGroup> }): JSX.Element => {
        const group = nodeProps.group
        return <>
            <div class='collapse-item d-flex align-items-center p-1' data-group-id={group.id} onClick={() => toggleGroupCollapse(group)}>
                <ProfileIcon class='ms-1' icon={group.icon ?? (isCollapsed(group) ? 'far fa-folder' : 'far fa-folder-open')} color={group.color} />
                <span class='ms-3 me-auto'>{group.name || t('Ungrouped')}</span>
                <Show when={group.editable && group.name}>
                    <button class='btn btn-sm btn-link hover-reveal ms-2' aria-label={t('Edit')} onClick={e => { e.stopPropagation(); editProfileGroup(group) }}>
                        <i class='fas fa-pencil-alt' />
                    </button>
                    <button class='btn btn-sm btn-link hover-reveal ms-2' aria-label={t('Delete')} onClick={e => { e.stopPropagation(); deleteProfileGroup(group) }}>
                        <i class='fas fa-trash-alt' />
                    </button>
                </Show>
            </div>
            <Show when={!isCollapsed(group)}>
                <For each={group.profiles ?? []}>{profile =>
                    <Show when={isProfileVisible(profile)}>
                        <ProfileRow profile={profile} />
                    </Show>
                }</For>
                <For each={group.children ?? []}>{child =>
                    <div class='ps-4'><GroupNode group={child} /></div>
                }</For>
            </Show>
        </>
    }

    return <div class='profiles-settings-tab'>
        <h3 class='mb-3'>{t('Profiles')}</h3>
        <Nav>
            <Nav.List class='nav-tabs'>
                <Nav.Link value='profiles'>{t('Profiles')}</Nav.Link>
                <Nav.Link value='advanced'>{t('Advanced')}</Nav.Link>
            </Nav.List>
            <div class='tab-content'>
                <Nav.Content value='profiles'>
                    <FormLine title={t('Default profile for new tabs')}>
                        <select class='form-control' data-testid='default-profile' onChange={e => {
                            config.store.terminal.profile = e.currentTarget.value
                            config.save()
                        }}>
                            <Show when={customProfiles().length > 0}>
                                <optgroup label={t('Custom Profiles')}>
                                    <For each={customProfiles()}>{profile =>
                                        <option value={profile.id} selected={config.store.terminal.profile === profile.id}>{profile.name}</option>
                                    }</For>
                                </optgroup>
                            </Show>
                            <optgroup label={t('Built-in Profiles')}>
                                <For each={builtinProfiles()}>{profile =>
                                    <option value={profile.id} selected={config.store.terminal.profile === profile.id}>{profile.name}</option>
                                }</For>
                            </optgroup>
                        </select>
                    </FormLine>

                    <div class='d-flex mb-3'>
                        <div class='input-group'>
                            <div class='input-group-text'><i class='fas fa-fw fa-search' /></div>
                            <input class='form-control' type='search' placeholder={t('Filter')}
                                value={filter()} onInput={e => setFilter(e.currentTarget.value)} />
                        </div>
                        <div class='d-inline-block flex-shrink-0 ms-3'>
                            <Dropdown placement='bottom-end'>
                                <Dropdown.Toggle class='btn btn-primary' caret data-testid='new-menu'>
                                    <i class='fas fa-fw fa-plus' />
                                    <span>{t('New')}</span>
                                </Dropdown.Toggle>
                                <Dropdown.Menu>
                                    <Dropdown.Item onSelect={() => newProfile()}>
                                        <i class='fas fa-fw fa-plus' />
                                        <span>{t('New profile')}</span>
                                    </Dropdown.Item>
                                    <Dropdown.Item onSelect={newProfileGroup}>
                                        <i class='fas fa-fw fa-plus' />
                                        <span>{t('New profile group')}</span>
                                    </Dropdown.Item>
                                </Dropdown.Menu>
                            </Dropdown>
                        </div>
                    </div>

                    <div class='d-flex flex-column my-3 p-2 collapse-container'>
                        <For each={rootGroups()}>{group => <GroupNode group={group} />}</For>
                    </div>
                </Nav.Content>

                <Nav.Content value='advanced'>
                    <Show when={config.store.profiles.length > 0}>
                        <FormLine class='content-box' title={t('Show recent profiles in selector')} description={t('Set to 0 to disable recent profiles')}>
                            <input class='form-control' type='number' min='0' step='1'
                                value={config.store.terminal.showRecentProfiles}
                                onInput={e => {
                                    const v = numberValue(e.currentTarget)
                                    if (v !== null) {
                                        config.store.terminal.showRecentProfiles = v
                                        config.save()
                                    }
                                }} />
                        </FormLine>
                        <FormLine class='content-box' title={t('Show built-in profiles in selector')} description={t('If disabled, only custom profiles will show up in the profile selector')}>
                            <Toggle checked={!!config.store.terminal.showBuiltinProfiles} onChange={v => {
                                config.store.terminal.showBuiltinProfiles = v
                                config.save()
                            }} />
                        </FormLine>
                    </Show>

                    <Show when={hostApp.platform === Platform.Windows}>
                        <FormLine class='content-box' title={t('Terminal identification')} description={t('How Tabby presents itself through environment vars')}>
                            <select class='form-control' onChange={e => {
                                config.store.terminal.identification = e.currentTarget.value
                                config.save()
                            }}>
                                <option value='wt' selected={config.store.terminal.identification === 'wt'}>Windows Terminal</option>
                                <option value='cygwin' selected={config.store.terminal.identification === 'cygwin'}>Cygwin</option>
                            </select>
                        </FormLine>
                    </Show>

                    <FormLine title={t('Default "Connect to" type')} description={t('Default connection type used by quick connect feature (ex. SSH, Telnet)')}>
                        <select class='form-control' onChange={e => {
                            config.store.defaultQuickConnectProvider = e.currentTarget.value
                            config.save()
                        }}>
                            <For each={quickConnectProviders}>{provider =>
                                <option value={provider.id} selected={config.store.defaultQuickConnectProvider === provider.id}>{provider.name}</option>
                            }</For>
                        </select>
                    </FormLine>

                    <FormLine class='content-box' title={t('Default profile settings')} description={t('These apply to all profiles of a given type')} />

                    <div class='list-group mt-3 mb-3 content-box'>
                        <For each={profileProviders}>{provider =>
                            <a class='list-group-item list-group-item-action d-flex align-items-center' data-provider-id={provider.id}
                                onClick={() => editDefaults(provider)}>
                                {t(provider.name)}
                                <div class='me-auto' />
                                <button class='btn btn-link hover-reveal ms-1' aria-label={t('Restore settings to defaults ?')}
                                    onClick={e => { e.stopPropagation(); deleteDefaults(provider) }}>
                                    <i class='fas fa-trash-arrow-up' />
                                </button>
                            </a>
                        }</For>
                    </div>
                </Nav.Content>
            </div>
        </Nav>
    </div>
}
