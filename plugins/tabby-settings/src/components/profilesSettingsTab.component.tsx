import deepClone from 'clone-deep'
import { For, Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Badge, Button, Card, ConfigService, Dropdown, HostAppService, List, ListItem, ModalService, NativeSelect, NumberInput, Platform, PlatformService,
    ProfileProvider, ProfilesService, QuickConnectProfileProvider, SelectorService, Toggle, TranslateService, useService, useServices, useSubscription,
    Tabs, TabsContent, TabsList, TabsTrigger, Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel, buttonVariants, cn, useTranslate, _,
    type PartialProfile, type PartialProfileGroup, type Profile, type ProfileGroup,
    ProfileIcon,
} from 'tabby-core'
import { EditProfileModal, type DefaultsMode } from './editProfileModal.component'
import { EditProfileGroupModal, type EditProfileGroupModalComponentResult } from './editProfileGroupModal.component'
import { FormLine, SearchField, SettingsHeading } from './settingsForm'
import './profilesSettingsTab.component.css'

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
function sortProfileGroups<G extends PartialProfileGroup<ProfileGroup>> (groups: G[]): G[] {
    const result = [...groups]
    result.sort((a, b) => a.name.localeCompare(b.name))
    result.sort((a, b) => (a.id === 'built-in' || !a.editable ? 1 : 0) - (b.id === 'built-in' || !b.editable ? 1 : 0))
    result.sort((a, b) => (a.id === 'ungrouped' ? 0 : 1) - (b.id === 'ungrouped' ? 0 : 1))
    return result
}

const TYPE_COLORS: Record<string, 'secondary'|'success'|'info'|'default'|'warning'> = {
    ssh: 'secondary',
    serial: 'success',
    telnet: 'info',
    'split-layout': 'default',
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

    const newProfileGroup = () => editProfileGroup({ id: 'new', name: '', icon: 'nf nf-fa-folder_o' })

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

    const isCollapsed = (group: PartialProfileGroup<CollapsableProfileGroup>) => collapsed()[group.id] ?? false

    // The tree's expanded branches mirror the persisted collapse flags
    const groupValue = (group: PartialProfileGroup<ProfileGroup>) => `g:${group.id}`
    // Built-in profiles may lack an id, so rows get their own tree values
    const profileRows = new Map<string, PartialProfile<Profile>>()
    let nextRow = 0
    const allGroups = (): PartialProfileGroup<CollapsableProfileGroup>[] => {
        const out: PartialProfileGroup<CollapsableProfileGroup>[] = []
        const walk = (groups: PartialProfileGroup<CollapsableProfileGroup>[]) => {
            for (const g of groups) {
                out.push(g)
                walk(g.children ?? [])
            }
        }
        walk(rootGroups())
        return out
    }
    const expanded = () => allGroups().filter(g => !isCollapsed(g)).map(groupValue)
    const onExpandedChange = (next: string[]) => {
        const open = new Set(next)
        const state = readCollapsed()
        for (const g of allGroups()) {
            state[g.id] = !open.has(groupValue(g))
        }
        window.localStorage[COLLAPSE_KEY] = JSON.stringify(state)
        setCollapsed(state)
    }
    // A click edits a profile through the row's own handler; this is Enter
    const onAction = (value: string, details: { source: string }) => {
        if (details.source !== 'keyboard' || !value.startsWith('p:')) {
            return
        }
        const profile = profileRows.get(value)
        if (profile && !profile.isBuiltin) {
            editProfile(profile)
        }
    }

    // Keeps the row's buttons and menu from toggling, selecting or arrowing through the tree
    const shield = {
        onClick: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation() },
        onKeyDown: (e: KeyboardEvent) => e.stopPropagation(),
    }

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

    /** Row indent per tree level, past the chevron of a group row */
    const indent = (depth: number) => ({ 'padding-inline-start': `${0.25 + depth * 1.5}rem` })

    const ProfileRow = (rowProps: { profile: PartialProfile<Profile>, depth: number }): JSX.Element => {
        const profile = rowProps.profile
        const value = `p:${nextRow++}`
        profileRows.set(value, profile)
        onCleanup(() => profileRows.delete(value))
        return <TreeItem value={value} label={profile.name}><TreeItemLabel
            class={cn('tw:h-9 tw:rounded-md tw:pe-1', profile.isBuiltin ? 'tw:cursor-default' : 'tw:cursor-pointer')}
            style={indent(rowProps.depth)}
            data-profile-id={profile.id}
            onClick={() => { if (!profile.isBuiltin) { editProfile(profile) } }}
        >
            <span class='tw:w-5 tw:shrink-0' />
            <ProfileIcon class='tw:ms-1' icon={profile.icon} color={profile.color} />
            <span class='tw:ms-4 no-wrap'>{profile.name}</span>
            <div class='tw:text-muted-foreground no-wrap tw:ms-2'>{getDescription(profile)}</div>
            <div class='tw:me-auto' />
            <div class='tw:flex tw:items-center hover-reveal' {...shield}>
                <Show when={!profile.isTemplate}>
                    <Button variant='ghost' size='icon' class='tw:ms-1' aria-label={t('Launch')} onClick={() => launchProfile(profile)}>
                        <i class='nf nf-fa-play' />
                    </Button>
                </Show>
                <Dropdown placement='bottom-end'>
                    <Dropdown.Toggle class={buttonVariants({ variant: 'ghost', size: 'icon', class: 'tw:ms-1' })} aria-label={t('Options')}>
                        <i class='nf nf-fw nf-fa-ellipsis_vertical' />
                    </Dropdown.Toggle>
                    <Dropdown.Menu>
                        <Dropdown.Item onSelect={() => newProfile(profile)}>
                            <i class='nf nf-fw nf-fa-copy' />
                            <span>{t('Duplicate')}</span>
                        </Dropdown.Item>
                        <Show when={profile.id && !isProfileBlacklisted(profile)}>
                            <Dropdown.Item onSelect={() => setBlacklisted(profile, true)}>
                                <i class='nf nf-fw nf-fa-eye_slash' />
                                <span>{t('Hide')}</span>
                            </Dropdown.Item>
                        </Show>
                        <Show when={profile.id && isProfileBlacklisted(profile)}>
                            <Dropdown.Item onSelect={() => setBlacklisted(profile, false)}>
                                <i class='nf nf-fw nf-fa-eye' />
                                <span>{t('Show')}</span>
                            </Dropdown.Item>
                        </Show>
                        <Show when={!profile.isBuiltin}>
                            <Dropdown.Item onSelect={() => deleteProfile(profile)}>
                                <i class='nf nf-fw nf-fa-trash_can' />
                                <span>{t('Delete')}</span>
                            </Dropdown.Item>
                        </Show>
                    </Dropdown.Menu>
                </Dropdown>
            </div>
            <Show when={getTypeLabel(profile)}>
                <Badge class='tw:ms-1' variant={getTypeColorClass(profile)}>{getTypeLabel(profile)}</Badge>
            </Show>
            <Show when={isProfileBlacklisted(profile)}>
                <div class='tw:ms-1 tw:text-destructive nf nf-fa-eye_slash' />
            </Show>
        </TreeItemLabel></TreeItem>
    }

    const GroupNode = (nodeProps: { group: PartialProfileGroup<CollapsableProfileGroup>, depth: number }): JSX.Element => {
        const group = nodeProps.group
        return <TreeItem value={groupValue(group)} label={group.name || t('Ungrouped')}>
            <TreeItemLabel class='tw:h-9 tw:cursor-pointer tw:rounded-md tw:pe-1' style={indent(nodeProps.depth)} data-group-id={group.id}>
                <TreeItemIndicator class='tw:w-5' />
                <ProfileIcon class='tw:ms-1' icon={group.icon ?? (isCollapsed(group) ? 'nf nf-fa-folder_o' : 'nf nf-fa-folder_open_o')} color={group.color} />
                <span class='tw:ms-4 tw:me-auto'>{group.name || t('Ungrouped')}</span>
                <Show when={group.editable && group.name}>
                    <div class='tw:flex tw:items-center hover-reveal' {...shield}>
                        <Button variant='ghost' size='icon' class='tw:ms-2' aria-label={t('Edit')} onClick={() => editProfileGroup(group)}>
                            <i class='nf nf-fa-pencil' />
                        </Button>
                        <Button variant='ghost' size='icon' aria-label={t('Delete')} onClick={() => deleteProfileGroup(group)}>
                            <i class='nf nf-fa-trash_can' />
                        </Button>
                    </div>
                </Show>
            </TreeItemLabel>
            <TreeGroup>
                <For each={group.profiles ?? []}>{profile =>
                    <Show when={isProfileVisible(profile)}>
                        <ProfileRow profile={profile} depth={nodeProps.depth + 1} />
                    </Show>
                }</For>
                <For each={group.children ?? []}>{child =>
                    <GroupNode group={child} depth={nodeProps.depth + 1} />
                }</For>
            </TreeGroup>
        </TreeItem>
    }

    return <div class='profiles-settings-tab'>
        <SettingsHeading class='tw:mb-4'>{t('Profiles')}</SettingsHeading>
        <Tabs defaultValue='profiles'>
            <TabsList>
                <TabsTrigger value='profiles'>{t('Profiles')}</TabsTrigger>
                <TabsTrigger value='advanced'>{t('Advanced')}</TabsTrigger>
            </TabsList>
            <div>
                <TabsContent value='profiles'>
                    <FormLine title={t('Default profile for new tabs')}>
                        <NativeSelect data-testid='default-profile' onChange={e => {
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
                        </NativeSelect>
                    </FormLine>

                    <div class='tw:flex tw:items-center tw:gap-3 tw:mb-3'>
                        <SearchField placeholder={t('Filter')} value={filter()} onInput={setFilter} />
                        <div class='tw:shrink-0'>
                            <Dropdown placement='bottom-end'>
                                <Dropdown.Toggle class={buttonVariants()} caret data-testid='new-menu'>
                                    <i class='nf nf-fw nf-fa-plus' />
                                    <span>{t('New')}</span>
                                </Dropdown.Toggle>
                                <Dropdown.Menu>
                                    <Dropdown.Item onSelect={() => newProfile()}>
                                        <i class='nf nf-fw nf-fa-plus' />
                                        <span>{t('New profile')}</span>
                                    </Dropdown.Item>
                                    <Dropdown.Item onSelect={newProfileGroup}>
                                        <i class='nf nf-fw nf-fa-plus' />
                                        <span>{t('New profile group')}</span>
                                    </Dropdown.Item>
                                </Dropdown.Menu>
                            </Dropdown>
                        </div>
                    </div>

                    <Card class='tw:my-3 tw:p-1.5'>
                        <Tree
                            mode='none'
                            aria-label={t('Profiles')}
                            class='tw:flex tw:flex-col tw:gap-0.5'
                            expanded={expanded()}
                            onExpandedChange={onExpandedChange}
                            onAction={onAction}
                        >
                            <For each={rootGroups()}>{group => <GroupNode group={group} depth={0} />}</For>
                        </Tree>
                    </Card>
                </TabsContent>

                <TabsContent value='advanced'>
                    <Show when={config.store.profiles.length > 0}>
                        <FormLine class='content-box' title={t('Show recent profiles in selector')} description={t('Set to 0 to disable recent profiles')}>
                            <NumberInput class='tw:w-1/3 tw:min-w-32 tw:flex-none' min={0} step={1}
                                aria-label={t('Show recent profiles in selector')}
                                value={config.store.terminal.showRecentProfiles}
                                onChange={v => {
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
                            <NativeSelect onChange={e => {
                                config.store.terminal.identification = e.currentTarget.value
                                config.save()
                            }}>
                                <option value='wt' selected={config.store.terminal.identification === 'wt'}>Windows Terminal</option>
                                <option value='cygwin' selected={config.store.terminal.identification === 'cygwin'}>Cygwin</option>
                            </NativeSelect>
                        </FormLine>
                    </Show>

                    <FormLine title={t('Default "Connect to" type')} description={t('Default connection type used by quick connect feature (ex. SSH, Telnet)')}>
                        <NativeSelect onChange={e => {
                            config.store.defaultQuickConnectProvider = e.currentTarget.value
                            config.save()
                        }}>
                            <For each={quickConnectProviders}>{provider =>
                                <option value={provider.id} selected={config.store.defaultQuickConnectProvider === provider.id}>{provider.name}</option>
                            }</For>
                        </NativeSelect>
                    </FormLine>

                    <FormLine class='content-box' title={t('Default profile settings')} description={t('These apply to all profiles of a given type')} />

                    <List class='tw:my-3 content-box'>
                        <For each={profileProviders}>{provider =>
                            <ListItem action class='tw:h-9 tw:py-0' data-provider-id={provider.id}
                                onClick={() => editDefaults(provider)}>
                                {t(provider.name)}
                                <div class='tw:me-auto' />
                                <Button variant='ghost' size='icon' class='hover-reveal tw:ms-1' aria-label={t('Restore settings to defaults ?')}
                                    onClick={e => { e.stopPropagation(); deleteDefaults(provider) }}>
                                    <i class='nf nf-fa-trash_arrow_up' />
                                </Button>
                            </ListItem>
                        }</For>
                    </List>
                </TabsContent>
            </div>
        </Tabs>
    </div>
}
