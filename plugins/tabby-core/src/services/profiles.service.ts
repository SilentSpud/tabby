import { Injectable, Inject, Optional } from '../di'
import { SETTINGS_TAB } from '../api/views'
import { TranslateService, _ } from '../ui/i18n'
import { NewTabParameters, type TabComponentType } from './tabs.service'
import { BaseTabComponent } from '../components/baseTab.component'
import { QuickConnectProfileProvider, PartialProfile, PartialProfileGroup, Profile, ProfileGroup, ProfileProvider, SharedProfileSource } from '../api/profileProvider'
import { SelectorOption } from '../api/selector'
import { PlatformService } from '../api/platform'
import { AppService } from './app.service'
import { configMerge, ConfigProxy, ConfigService, dropStoredDefaults, FullyDefined } from './config.service'
import { NotificationsService } from './notifications.service'
import { SelectorService } from './selector.service'
import { ProfileStartupService } from './profileStartup.service'
import deepClone from 'clone-deep'
import { v4 as uuidv4 } from 'uuid'
import slugify from 'slugify'
import { distributeProfilesByGroup } from './profiles.util'
import { parseQuickConnectTarget, QuickConnectTargetError } from './quickConnectTarget'
import { ModalService } from '../ui/modal'
import { QuickConnectModal, QuickConnectModalProps } from '../components/quickConnectModal.component'
import { Observable, Subject } from 'rxjs'

const QUICK_CONNECT_ERRORS: Record<QuickConnectTargetError, string> = {
    empty: _('Enter a host name or IP address'),
    whitespace: _('A host name can\'t contain spaces or line breaks'),
    host: _('This is not a valid host name or IP address'),
    port: _('The port has to be a number from 1 to 65535'),
    user: _('This is not a valid user name'),
}

/** Where a quick connect query goes: {@link ProfilesService.routeQuickConnect} */
export interface QuickConnectRoute {
    provider: QuickConnectProfileProvider<any>
    profile: PartialProfile<Profile>
}

/** A provider's free-input quick connect entry, as the selector and the palette list it */
export interface QuickConnectOffer {
    provider: QuickConnectProfileProvider<any>
    /** The `defaultQuickConnectProvider` setting's pick */
    isDefault: boolean
    /** Parses `query`, preferring this provider; see {@link ProfilesService.routeQuickConnect}. */
    route: (query: string) => QuickConnectRoute|null
}

/** Reads and writes profiles and profile groups, and opens them in tabs. */
@Injectable({ providedIn: 'root' })
export class ProfilesService {
    private profileDefaults = {
        id: '',
        type: '',
        name: '',
        group: '',
        options: {},
        icon: '',
        color: '',
        disableDynamicTitle: false,
        weight: 0,
        isBuiltin: false,
        isTemplate: false,
        isQuickConnect: false,
        terminalColorScheme: null,
        behaviorOnSessionEnd: 'auto',
        reconnectOnStart: false,
    }

    /** A profile opened by quick connect, as its tab opens: what a recent list can reopen */
    get quickConnected$ (): Observable<PartialProfile<Profile>> { return this.quickConnected }
    private quickConnected = new Subject<PartialProfile<Profile>>()

    constructor (
        private app: AppService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private selector: SelectorService,
        private translate: TranslateService,
        private platform: PlatformService,
        private modals: ModalService,
        @Inject(ProfileProvider) private profileProviders: ProfileProvider<Profile>[],
        @Optional() @Inject(SETTINGS_TAB) private settingsTab: TabComponentType<BaseTabComponent>|null,
        @Optional() @Inject(ProfileStartupService) private startup: ProfileStartupService|null = null,
        @Optional() @Inject(SharedProfileSource) private sharedSources: SharedProfileSource[]|null = null,
    ) {
        config.ready$.subscribe(() => {
            if (this.dropStoredDefaults()) {
                void config.save()
            }
        })
    }

    /**
     * Older versions stored the array defaults a profile read on connect (Eugeny/tabby#12009).
     * Those still equal to the profile's defaults are dropped so it follows later changes; the
     * ones that differ can't be told from the user's own and stay. Returns whether any went.
     */
    dropStoredDefaults (): boolean {
        let changed = false
        for (const profile of this.config.store.profiles ?? []) {
            if (profile?.options instanceof Object && this.providerForProfile(profile)) {
                const defaults = this.getProfileDefaults(profile).reduce(configMerge, {})
                changed = dropStoredDefaults(profile, defaults) || changed
            }
        }
        return changed
    }

    /*
    * Methods used to interact with ProfileProvider
    */

    /** All registered profile providers. */
    getProviders (): ProfileProvider<Profile>[] {
        return [...this.profileProviders]
    }

    /** The provider handling `profile.type`, or null if none does (its plugin may be missing). */
    providerForProfile <T extends Profile> (profile: PartialProfile<T>): ProfileProvider<T>|null {
        const provider = this.profileProviders.find(x => x.id === profile.type) ?? null
        return provider as unknown as ProfileProvider<T>|null
    }

    /** The provider's one-line description of the profile. */
    getDescription <P extends Profile> (profile: PartialProfile<P>): string|null {
        const fullProfile = this.getConfigProxyForProfile(profile)
        if (this.isQuickConnectProfile(fullProfile)) {
            return this.translate.instant(_('Quick connect'))
        }
        return this.providerForProfile(fullProfile)?.getDescription(fullProfile) ?? null
    }

    /*
    * Methods used to interact with Profile
    */

    /**
    * Return ConfigProxy for a given Profile
    * arg: skipUserDefaults -> do not merge global provider defaults in ConfigProxy
    * arg: skipGroupDefaults -> do not merge parent group provider defaults in ConfigProxy
    */
    getConfigProxyForProfile <T extends Profile> (profile: PartialProfile<T>, options?: { skipGlobalDefaults?: boolean, skipGroupDefaults?: boolean }): FullyDefined<T> & ConfigProxy<FullyDefined<T>> {
        const defaults = this.getProfileDefaults(profile, options).reduce(configMerge, {})
        return new ConfigProxy(profile, defaults) as any
    }

    /**
    * Re-resolve a long-lived profile against the current config, so it picks up config
    * changes made since it was created (e.g. a tab reconnecting after the profile was edited).
    *
    * When a profile with the same id is still stored, a NEW ConfigProxy is built over the
    * stored object: refreshing the defaults alone is not enough, because {@link writeProfile}
    * replaces nested objects such as `options` wholesale and the old proxy would keep
    * reading the stale ones. Otherwise only the provider/group defaults are re-resolved
    * into the given proxy. Always use the return value. Pass the same options the proxy
    * was built with; non-ConfigProxy profiles are returned unchanged.
    */
    refreshConfigProxyForProfile <T extends Profile> (profile: FullyDefined<T>, options?: { skipGlobalDefaults?: boolean, skipGroupDefaults?: boolean }): FullyDefined<T> {
        if (profile instanceof ConfigProxy) {
            const stored = profile.id ? (this.config.store.profiles ?? []).find((p: PartialProfile<Profile>) => p.id === profile.id) : undefined
            if (stored) {
                return this.getConfigProxyForProfile(stored as PartialProfile<T>, options)
            }
            const defaults = this.getProfileDefaults(profile, options).reduce(configMerge, {})
            profile.__setDefaults(defaults)
        }
        return profile
    }

    /**
    * Return an Array of Profiles
    * arg: includeBuiltin (default: true) -> include BuiltinProfiles
    * arg: clone (default: false) -> return deepclone Array
    */
    async getProfiles (options?: { includeBuiltin?: boolean, clone?: boolean }): Promise<PartialProfile<Profile>[]> {
        // A copy: sorting `config.store.profiles` itself would reorder the saved config
        let list = [...this.config.store.profiles ?? []]
        if (options?.includeBuiltin ?? true) {
            const lists = await Promise.all([
                ...this.config.enabledServices(this.profileProviders).map(x => x.getBuiltinProfiles()),
                ...this.config.enabledServices(this.sharedSources ?? []).map(x => this.sharedProfiles(x)),
            ])
            list = [
                ...this.config.store.profiles ?? [],
                ...lists.reduce((a, b) => a.concat(b), []),
            ]
        }

        // Resolve each profile's group name once, not on every comparison
        const keys = new WeakMap<object, string>()
        const sortKey = (p: PartialProfile<Profile>): string => {
            let key = keys.get(p)
            if (key === undefined) {
                key = `${this.resolveProfileGroupName(p.group ?? '')} / ${p.name}`
                keys.set(p, key)
            }
            return key
        }
        list.sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
        list.sort((a, b) => (a.isBuiltin ? 1 : 0) - (b.isBuiltin ? 1 : 0))
        return options?.clone ? deepClone(list) : list
    }

    private async sharedProfiles (source: SharedProfileSource): Promise<PartialProfile<Profile>[]> {
        try {
            return (await source.getSharedProfiles()).map(p => ({ ...p, group: p.group || this.translate.instant('Shared'), isBuiltin: true }))
        } catch (error) {
            console.warn('Could not load the shared profiles:', error)
            return []
        }
    }

    /**
    * Insert a new Profile in config
    * arg: genId (default: true) -> generate uuid in before pushing Profile into config
    */
    async newProfile (profile: PartialProfile<Profile>, options?: { genId?: boolean }): Promise<void> {
        if (options?.genId ?? true) {
            profile.id = `${profile.type}:custom:${slugify(profile.name)}:${uuidv4()}`
        }

        const cProfile = this.config.store.profiles.find(p => p.id === profile.id)
        if (cProfile) {
            throw new Error(`Cannot insert new Profile, duplicated Id: ${profile.id}`)
        }

        this.config.store.profiles.push(profile)
    }

    /**
    * Write a Profile in config
    */
    async writeProfile (profile: PartialProfile<Profile>): Promise<void> {
        const cProfile = this.config.store.profiles.find(p => p.id === profile.id)
        if (cProfile) {
            // Fully replace the config
            for (const k in cProfile) {
                delete cProfile[k]
            }
            Object.assign(cProfile, profile)
        }
    }

    /**
    * Delete a Profile from config
    */
    async deleteProfile (profile: PartialProfile<Profile>): Promise<void> {
        this.providerForProfile(profile)?.deleteProfile(this.getConfigProxyForProfile(profile))
        this.config.store.profiles = this.config.store.profiles.filter(p => p.id !== profile.id)

        const profileHotkeyName = ProfilesService.getProfileHotkeyName(profile)
        if (Object.hasOwn(this.config.store.hotkeys.profile, profileHotkeyName)) {
            const profileHotkeys = deepClone(this.config.store.hotkeys.profile)
            delete profileHotkeys[profileHotkeyName]
            this.config.store.hotkeys.profile = profileHotkeys
        }
    }

    /**
    * Delete all Profiles from config using option filter
    * arg: filter (p: PartialProfile<Profile>) => boolean -> predicate used to decide which profiles have to be deleted
    */
    async bulkDeleteProfiles (filter: (p: PartialProfile<Profile>) => boolean): Promise<void> {
        for (const profile of this.config.store.profiles.filter(filter)) {
            this.providerForProfile(profile)?.deleteProfile(this.getConfigProxyForProfile(profile))

            const profileHotkeyName = ProfilesService.getProfileHotkeyName(profile)
            if (Object.hasOwn(this.config.store.hotkeys.profile, profileHotkeyName)) {
                const profileHotkeys = deepClone(this.config.store.hotkeys.profile)
                delete profileHotkeys[profileHotkeyName]
                this.config.store.hotkeys.profile = profileHotkeys
            }
        }

        this.config.store.profiles = this.config.store.profiles.filter(x => !filter(x))
    }

    /** Opens the profile in a new tab; null if the user backed out or it opens no tab. */
    async openNewTabForProfile <P extends Profile> (profile: PartialProfile<P>): Promise<BaseTabComponent|null> {
        const params = await this.newTabParametersForProfile(profile)
        if (params) {
            return this.app.openNewTab(params)
        }
        return null
    }

    /** The icon of the provider's template for this profile's type, e.g. SSH's for an SSH quick connect */
    private async connectionTypeIcon (provider: ProfileProvider<Profile>, profile: PartialProfile<Profile>): Promise<string|null> {
        const templates = (await provider.getBuiltinProfiles()).filter(p => p.isTemplate && p.icon)
        return (templates.find(p => p.type === profile.type) ?? templates[0])?.icon ?? null
    }

    /** The tab to create for a profile, asking for a quick connect host first; null if no tab should open. */
    async newTabParametersForProfile <P extends Profile> (profile: PartialProfile<P>): Promise<NewTabParameters<BaseTabComponent>|null> {
        if (this.isQuickConnectProfile(profile)) {
            const target = await this.promptQuickConnectTarget(profile)
            if (!target) {
                return null
            }
            profile = target
        }
        const fullProfile = this.getConfigProxyForProfile(profile)
        const provider = this.providerForProfile(fullProfile)
        // No id: a host typed in a selector, the CLI or a quick connect prompt, not a saved profile
        const quickConnected = !profile.id && provider instanceof QuickConnectProfileProvider
        // Here rather than in openNewTabForProfile so splits and tab switches start it too
        if (await provider?.launchWithoutTab?.(fullProfile)) {
            return null
        }
        const params = await provider?.getNewTabParameters(fullProfile) ?? null
        if (params) {
            params.inputs ??= {}
            params.inputs['title'] = profile.name
            if (fullProfile.disableDynamicTitle) {
                params.inputs['disableDynamicTitle'] = true
            }
            if (fullProfile.color) {
                params.inputs['color'] = fullProfile.color
            }
            // No icon of its own (a quick connect, say): its connection type's
            const icon = fullProfile.icon || (provider && await this.connectionTypeIcon(provider, fullProfile))
            if (icon) {
                params.inputs['icon'] = icon
            }
            if (quickConnected) {
                this.quickConnected.next(profile)
            }
        }
        return params
    }

    /** Like {@link openNewTabForProfile}, also remembering the profile in the recent list. */
    async launchProfile (profile: PartialProfile<Profile>): Promise<void> {
        if (!await this.openNewTabForProfile(profile)) {
            return
        }

        let recentProfiles: PartialProfile<Profile>[] = JSON.parse(window.localStorage['recentProfiles'] ?? '[]')
        if (this.config.store.terminal.showRecentProfiles > 0) {
            recentProfiles = recentProfiles.filter(x => x.group !== profile.group || x.name !== profile.name)
            recentProfiles.unshift(profile)
            recentProfiles = recentProfiles.slice(0, this.config.store.terminal.showRecentProfiles)
        } else {
            recentProfiles = []
        }
        window.localStorage['recentProfiles'] = JSON.stringify(recentProfiles)
    }

    /** Whether opening this profile asks for a host first ({@link Profile.isQuickConnect}) */
    isQuickConnectProfile (profile: PartialProfile<Profile>): boolean {
        return !!this.getConfigProxyForProfile(profile).isQuickConnect && this.providerForProfile(profile) instanceof QuickConnectProfileProvider
    }

    /**
     * Asks for the host of a quick connect profile and has it confirmed. Resolves with a copy of
     * the profile pointed at that host, or null when the user backs out.
     */
    async promptQuickConnectTarget <P extends Profile> (profile: PartialProfile<P>): Promise<PartialProfile<P>|null> {
        const provider = this.providerForProfile(profile)
        if (!(provider instanceof QuickConnectProfileProvider)) {
            return null
        }
        const qcProvider = provider as unknown as QuickConnectProfileProvider<any>
        const props: QuickConnectModalProps<PartialProfile<P>> = {
            profileName: profile.name,
            profileSummary: (await qcProvider.getConnectionSummary(this.getConfigProxyForProfile(profile))).filter(x => x),
            resolve: async input => {
                const parsed = parseQuickConnectTarget(input)
                if ('error' in parsed) {
                    return { error: this.translate.instant(QUICK_CONNECT_ERRORS[parsed.error]) }
                }
                const resolved = qcProvider.applyQuickConnectTarget(deepClone(profile), parsed.target) as PartialProfile<P>
                const full = this.getConfigProxyForProfile(resolved)
                resolved.name = `${qcProvider.getSuggestedName(full) ?? parsed.target.host} (${profile.name})`
                // A copy that keeps the template's id would be taken for the template itself
                delete resolved.id
                return {
                    target: parsed.target.host,
                    summary: [
                        this.translate.instant(_('Profile: {name}'), { name: profile.name }),
                        ...await qcProvider.getConnectionSummary(full),
                    ],
                    value: resolved,
                }
            },
        }
        return this.modals.open<QuickConnectModalProps<PartialProfile<P>>, PartialProfile<P>|null>(QuickConnectModal, props, { backdrop: 'static' })
            .result.catch(() => null)
    }

    /** The profile's key under `hotkeys.profile` in the config. */
    static getProfileHotkeyName (profile: PartialProfile<Profile>): string {
        return (profile.id ?? profile.name).replace(/\./g, '-')
    }

    /*
    * Methods used to interact with Profile Selector
    */

    /**
     * For profiles opened together: puts jump hosts and the like first and has the sessions that
     * go through another of them wait for it ({@link ProfileStartupService})
     */
    prepareLaunchBatch <P extends PartialProfile<Profile>> (profiles: P[]): P[] {
        return this.startup?.prepareBatch(profiles, x => this.getConfigProxyForProfile(x)) ?? profiles
    }

    /**
     * Opens several profiles one after another, asking first.
     * Built-in profiles are skipped.
     */
    async launchProfiles (profiles: PartialProfile<Profile>[]): Promise<void> {
        profiles = profiles.filter(x => !x.isBuiltin)
        if (profiles.length > 1) {
            const result = await this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant('Open {count} profiles?', { count: profiles.length }),
                buttons: [this.translate.instant('Open'), this.translate.instant('Cancel')],
                defaultId: 0,
                cancelId: 1,
            })
            if (result.response !== 0) {
                return
            }
        }
        for (const profile of this.prepareLaunchBatch(profiles)) {
            try {
                await this.launchProfile(profile)
            } catch (error) {
                // e.g. a dismissed prompt - carry on with the rest
                console.error('Could not open profile', profile.name, error)
            }
        }
    }

    /** A {@link SelectorOption} describing the profile, for a picker. */
    selectorOptionForProfile <P extends Profile, T> (profile: PartialProfile<P>): SelectorOption<T> {
        const fullProfile = this.getConfigProxyForProfile(profile)
        const provider = this.providerForProfile(fullProfile)
        const freeInputEquivalent = provider instanceof QuickConnectProfileProvider && !fullProfile.isQuickConnect ? provider.intoQuickConnectString(fullProfile) ?? undefined : undefined
        return {
            ...profile,
            icon: profile.icon ?? undefined,
            color: profile.color ?? undefined,
            group: this.resolveProfileGroupPath(profile.group ?? '').join(' 🡒 '),
            freeInputEquivalent,
            description: fullProfile.isQuickConnect ? this.translate.instant(_('Quick connect')) : provider?.getDescription(fullProfile),
        }
    }

    /** Fills each group's `children` from `parentGroupId` and returns the roots. Modifies the groups passed in. */
    buildGroupTree (groups: PartialProfileGroup<ProfileGroup & { children: any }>[]): PartialProfileGroup<ProfileGroup & { children: any }>[] {
        const map = new Map<string, PartialProfileGroup<ProfileGroup & { children: any }>>()

        for (const group of groups) {
            group.children = []
            map.set(group.id, group)
        }

        const roots: PartialProfileGroup<ProfileGroup & { children: any }>[] = []

        for (const group of groups) {
            if (group.parentGroupId) {
                const parent = map.get(group.parentGroupId)
                if (parent) {
                    parent.children.push(group)
                } else { roots.push(group) } // Orphaned group, treat as root
            } else {
                roots.push(group)
            }
        }

        return roots
    }

    /** Lets the user pick a profile or type a quick connect address; null if nothing is to be opened. */
    showProfileSelector (): Promise<PartialProfile<Profile> | null> {
        if (this.selector.active) {
            return Promise.resolve(null)
        }

        // eslint-disable-next-line no-async-promise-executor -- the body catches its own errors and rejects with them
        return new Promise<PartialProfile<Profile>|null>(async (resolve, reject) => {
            try {
                const recentProfiles = this.getRecentProfiles()

                let options: SelectorOption<void>[] = recentProfiles.map((p, i) => ({
                    ...this.selectorOptionForProfile(p),
                    group: this.translate.instant('Recent'),
                    icon: 'nf nf-fa-clock_rotate_left',
                    color: p.color ?? undefined,
                    weight: i - (recentProfiles.length + 1),
                    callback: async () => {
                        if (p.id) {
                            p = (await this.getProfiles()).find(x => x.id === p.id) ?? p
                        }
                        resolve(p)
                    },
                }))
                if (recentProfiles.length) {
                    options.push({
                        name: this.translate.instant('Clear recent profiles'),
                        group: this.translate.instant('Recent'),
                        icon: 'nf nf-fa-eraser',
                        weight: -1,
                        callback: async () => {
                            window.localStorage.removeItem('recentProfiles')
                            this.config.save()
                            resolve(null)
                        },
                    })
                }

                let profiles = await this.getProfiles()

                if (!this.config.store.terminal.showBuiltinProfiles) {
                    profiles = profiles.filter(x => !x.isBuiltin)
                } else {
                    profiles = profiles.map(p => {
                        if (p.isBuiltin) { p.group ||= 'Built-in' }
                        if (!p.icon) { p.icon = 'nf nf-fa-network_wired' }
                        return p
                    })
                }

                profiles = profiles.filter(x => !x.isTemplate)

                profiles = profiles.filter(x => x.id && !this.config.store.profileBlacklist.includes(x.id))

                options = [...options, ...profiles.map((p): SelectorOption<void> => ({
                    ...this.selectorOptionForProfile(p),
                    weight: p.isBuiltin ? 2 : 1,
                    callback: () => resolve(p),
                }))]

                // One "open all" entry per group, covering its subgroups
                const isInGroup = (id: string|undefined, groupId: string) => {
                    for (let depth = 0; id && depth <= 30; depth++) {
                        if (id === groupId) {
                            return true
                        }
                        id = this.resolveProfileGroup(id)?.parentGroupId
                    }
                    return false
                }
                for (const group of this.getSyncProfileGroups()) {
                    const members = profiles.filter(p => !p.isBuiltin && isInGroup(p.group, group.id))
                    if (members.length > 1) {
                        options.push({
                            name: this.translate.instant('Open all in group'),
                            description: this.translate.instant('{count} profiles', { count: members.length }),
                            group: this.resolveProfileGroupPath(group.id).join(' 🡒 '),
                            icon: 'nf nf-fa-layer_group',
                            weight: 1,
                            callback: () => {
                                resolve(null)
                                this.launchProfiles(members)
                            },
                        })
                    }
                }

                const settingsTab = this.settingsTab
                if (settingsTab) {
                    options.push({
                        name: this.translate.instant('Manage profiles'),
                        icon: 'nf nf-fa-window_restore',
                        weight: 10,
                        callback: () => {
                            this.app.openNewTabRaw({
                                type: settingsTab,
                                inputs: { activeTab: 'profiles' },
                            })
                            resolve(null)
                        },
                    })
                }

                for (const offer of this.getQuickConnectOffers()) {
                    options.push({
                        name: this.translate.instant('Quick connect'),
                        freeInputPattern: this.translate.instant('Connect to "%s"...'),
                        description: `(${offer.provider.name.toUpperCase()})`,
                        icon: 'nf nf-fa-arrow_right',
                        weight: offer.isDefault ? 0 : 1,
                        callback: query => resolve(offer.route(query)?.profile ?? null),
                    })
                }

                await this.selector.show(this.translate.instant('Select profile or enter an address'), options).catch(() => reject())
            } catch (err) {
                reject(err)
            }
        })
    }

    /** Recently launched profiles, newest first. */
    getRecentProfiles (): PartialProfile<Profile>[] {
        let recentProfiles: PartialProfile<Profile>[] = JSON.parse(window.localStorage['recentProfiles'] ?? '[]')
        recentProfiles = recentProfiles.slice(0, this.config.store.terminal.showRecentProfiles)
        return recentProfiles
    }

    /** Turns a quick connect query into a profile, showing an error and returning null if none can parse it. */
    async quickConnect (query: string): Promise<PartialProfile<Profile>|null> {
        const route = this.routeQuickConnect(query)
        if (!route) {
            this.notifications.error(`Could not parse "${query}"`)
        }
        return route?.profile ?? null
    }

    /** One free-input offer per quick connect provider, in registration order */
    getQuickConnectOffers (): QuickConnectOffer[] {
        return this.getQuickConnectProviders().map(provider => ({
            provider,
            isDefault: provider.id === this.config.store.defaultQuickConnectProvider,
            route: query => this.routeQuickConnect(query, provider),
        }))
    }

    /**
     * Picks the provider for a quick connect query and parses it. A URL whose scheme a provider
     * claims ({@link QuickConnectProfileProvider.quickConnectSchemes}) goes to that one, so `ws://...`
     * opens a WebSocket even from the SSH entry. Otherwise `via` (a provider or its id) parses
     * it; without `via`, the first provider that can. An unknown `via` routes nowhere
     */
    routeQuickConnect (query: string, via?: QuickConnectProfileProvider<any>|string): QuickConnectRoute|null {
        const providers = this.getQuickConnectProviders()
        const typedFor = typeof via === 'string' ? providers.find(x => x.id === via) : via
        if (via !== undefined && !typedFor) {
            return null
        }
        const parse = (provider: QuickConnectProfileProvider<any>): QuickConnectRoute|null => {
            const profile = provider.quickConnect(query)
            return profile ? { provider, profile } : null
        }
        const owner = this.schemeOwner(query)
        if (owner) {
            const route = parse(owner)
            // Typed for a provider, the owner's answer stands; untyped, the others get a go
            if (route || typedFor) {
                return route
            }
        }
        if (typedFor) {
            return parse(typedFor)
        }
        for (const provider of providers) {
            const route = parse(provider)
            if (route) {
                return route
            }
        }
        return null
    }

    /** @deprecated Use {@link routeQuickConnect}. Null `provider`: only a claimed scheme */
    quickConnectWith (provider: QuickConnectProfileProvider<any>|null, query: string): PartialProfile<Profile>|null {
        const via = provider ?? this.schemeOwner(query)
        return via ? this.routeQuickConnect(query, via)?.profile ?? null : null
    }

    private getQuickConnectProviders (): QuickConnectProfileProvider<any>[] {
        return this.profileProviders.filter((x): x is QuickConnectProfileProvider<any> => x instanceof QuickConnectProfileProvider)
    }

    private schemeOwner (query: string): QuickConnectProfileProvider<any>|null {
        const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(query.trim())?.[1].toLowerCase()
        return scheme ? this.getQuickConnectProviders().find(p => p.quickConnectSchemes.includes(scheme)) ?? null : null
    }

    /*
    * Methods used to interact with Profile/ProfileGroup/Global defaults
    */

    /**
    * Return global defaults for a given profile provider
    * Always return something, empty object if no defaults found
    */
    getProviderDefaults (provider: ProfileProvider<Profile>): any {
        const defaults = this.config.store.profileDefaults
        return defaults[provider.id] ?? {}
    }

    /**
    * Set global defaults for a given profile provider
    */
    setProviderDefaults (provider: ProfileProvider<Profile>, pdefaults: any): void {
        this.config.store.profileDefaults[provider.id] = pdefaults
    }

    /**
    * Return defaults for a given profile
    * Always return something, empty object if no defaults found
    * arg: skipUserDefaults -> do not merge global provider defaults in ConfigProxy
    * arg: skipGroupDefaults -> do not merge parent group provider defaults in ConfigProxy
    */
    getProfileDefaults (profile: PartialProfile<Profile>, options?: { skipGlobalDefaults?: boolean, skipGroupDefaults?: boolean }): any[] {
        const provider = this.providerForProfile(profile)

        return [
            this.profileDefaults,
            provider?.configDefaults ?? {},
            provider && !options?.skipGlobalDefaults ? this.getProviderDefaults(provider) : {},
            provider && !options?.skipGlobalDefaults && !options?.skipGroupDefaults ? this.getProviderProfileGroupDefaults(profile.group ?? '', provider) : {},
        ]
    }

    /*
    * Methods used to interact with ProfileGroup
    */

    /**
    * Synchronously return an Array of the existing ProfileGroups
    * Does not return builtin groups
    */
    getSyncProfileGroups (): PartialProfileGroup<ProfileGroup>[] {
        return deepClone(this.config.store.groups ?? [])
    }

    /**
    * Return an Array of the existing ProfileGroups
    * arg: includeProfiles (default: false) -> if false, does not fill up the profiles field of ProfileGroup
    * arg: includeNonUserGroup (default: false) -> if false, does not add built-in and ungrouped groups
    */
    async getProfileGroups (options?: { includeProfiles?: boolean, includeNonUserGroup?: boolean }): Promise<PartialProfileGroup<ProfileGroup>[]> {
        let profiles: PartialProfile<Profile>[] = []
        if (options?.includeProfiles) {
            profiles = await this.getProfiles({ includeBuiltin: options.includeNonUserGroup, clone: true })
        }

        let groups: PartialProfileGroup<ProfileGroup>[] = this.getSyncProfileGroups()
        for (const group of groups) {
            group.editable = true
        }
        if (options?.includeProfiles) {
            // What's left goes into the Built-in/Ungrouped groups below
            profiles = distributeProfilesByGroup(profiles, groups)
        }

        if (options?.includeNonUserGroup) {
            const builtInGroups: PartialProfileGroup<ProfileGroup>[] = []
            builtInGroups.push({
                id: 'built-in',
                name: this.translate.instant('Built-in'),
                editable: false,
                profiles: [],
            })

            const ungrouped: PartialProfileGroup<ProfileGroup> = {
                id: 'ungrouped',
                name: this.translate.instant('Ungrouped'),
                editable: false,
            }

            if (options.includeProfiles) {
                for (const profile of profiles.filter(p => p.isBuiltin)) {
                    let group: PartialProfileGroup<ProfileGroup> | undefined = builtInGroups.find(g => g.id === slugify(profile.group ?? 'built-in'))
                    if (!group) {
                        group = {
                            id: `${slugify(profile.group!)}`,
                            name: `${profile.group!}`,
                            editable: false,
                            profiles: [],
                        }
                        builtInGroups.push(group)
                    }

                    group.profiles!.push(profile)
                }

                ungrouped.profiles = profiles.filter(p => !p.isBuiltin)
            }

            groups = groups.concat(builtInGroups)
            groups.push(ungrouped)
        }

        return groups
    }

    /**
    * Insert a new ProfileGroup in config
    * arg: genId (default: true) -> generate uuid in before pushing Profile into config
    */
    async newProfileGroup (group: PartialProfileGroup<ProfileGroup>, options?: { genId?: boolean }): Promise<void> {
        if (options?.genId ?? true) {
            group.id = `${uuidv4()}`
        }

        const cProfileGroup = this.config.store.groups.find(p => p.id === group.id)
        if (cProfileGroup) {
            throw new Error(`Cannot insert new ProfileGroup, duplicated Id: ${group.id}`)
        }

        this.config.store.groups.push(group)
    }

    /**
    * Write a ProfileGroup in config
    */
    async writeProfileGroup (group: PartialProfileGroup<ProfileGroup>): Promise<void> {
        delete group.profiles
        delete group.editable

        const cGroup = this.config.store.groups.find(g => g.id === group.id)
        if (cGroup) {
            Object.assign(cGroup, group)
        }
    }

    /**
    * Delete a ProfileGroup from config
    */
    async deleteProfileGroup (group: PartialProfileGroup<ProfileGroup>, options?: { deleteProfiles?: boolean }): Promise<void> {
        this.config.store.groups = this.config.store.groups.filter(g => g.id !== group.id)
        if (options?.deleteProfiles) {
            await this.bulkDeleteProfiles((p) => p.group === group.id)
        } else {
            for (const profile of this.config.store.profiles.filter(x => x.group === group.id)) {
                delete profile.group
            }
        }
        if (Object.hasOwn(this.config.store.hotkeys['group-selectors'], group.id)) {
            const groupSelectorsHotkeys = { ...this.config.store.hotkeys['group-selectors'] }
            delete groupSelectorsHotkeys[group.id]
            this.config.store.hotkeys['group-selectors'] = groupSelectorsHotkeys
        }
    }

    /**
    * Resolve and return ProfileGroup Name from ProfileGroup ID
    */
    resolveProfileGroupName (groupId: string): string {
        const group = this.resolveProfileGroup(groupId)
        return group?.name ?? groupId
    }

    /** Group names from the outermost folder down to this group. */
    resolveProfileGroupPath (groupId: string): string[] {
        const groupNames: string[] = []
        let currentGroupId: string | undefined = groupId
        let depth = 0

        while (currentGroupId && depth <= 30) {
            const group = this.resolveProfileGroup(currentGroupId)
            if (!group) {
                groupNames.unshift(currentGroupId)
                break
            }

            if (group.name) { groupNames.unshift(group.name) }

            if (!group.parentGroupId) { break }
            currentGroupId = group.parentGroupId
            depth++
        }

        return groupNames
    }

    /**
    * Resolve and return ProfileGroup | null from ProfileGroup ID
    */
    resolveProfileGroup (groupId: string): PartialProfileGroup<ProfileGroup> | null {
        return this.config.store.groups.find(g => g.id === groupId) ?? null
    }

    /**
    * Return defaults for a given group ID and provider
    * Always return something, empty object if no defaults found
    * arg: skipUserDefaults -> do not merge global provider defaults in ConfigProxy
    */
    getProviderProfileGroupDefaults (groupId: string, provider: ProfileProvider<Profile>): any {
        return (this.config.store.groups ?? []).find(g => g.id === groupId)?.defaults?.[provider.id] ?? {}
    }

}
