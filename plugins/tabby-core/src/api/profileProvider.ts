/* eslint-disable @typescript-eslint/no-unused-vars */
import type { Component } from 'solid-js'
import type { BaseTabComponent } from '../components/baseTab.component'
import type { NewTabParameters } from '../services/tabs.service'
import type { FullyDefined } from '../services/config.service'
import type { QuickConnectTarget } from '../services/quickConnectTarget'

/** A saved connection or shell configuration; `type` names the {@link ProfileProvider} that opens it. */
export interface Profile {
    id: string
    type: string
    name: string
    group: string
    options: any

    icon: string | null
    color: string | null
    disableDynamicTitle: boolean
    behaviorOnSessionEnd: 'auto'|'keep'|'reconnect'|'close'
    /** Open again when Tabby starts if it was open when Tabby closed ({@link ProfileReconnectService}) */
    reconnectOnStart: boolean

    weight: number
    isBuiltin: boolean
    isTemplate: boolean
    /** Has no host of its own: opening it asks for one and connects with the rest of its settings */
    isQuickConnect: boolean
}

/** A profile of a connection to something, as opposed to a local shell. */
export interface ConnectableProfile extends Profile {
    clearServiceMessagesOnConnect: boolean
}

/** A profile as stored: only `type` and `name` are required, and unset settings fall back to defaults. */
export type PartialProfile<T extends Profile> = Omit<Omit<Omit<{
    [K in keyof T]?: T[K]
}, 'options'>, 'type'>, 'name'> & {
    type: string
    name: string
    options?: {
        [K in keyof T['options']]?: T['options'][K]
    }
}

/** A folder of profiles. `defaults` holds settings its profiles inherit. */
export interface ProfileGroup {
    id: string
    parentGroupId?: string
    icon?: string
    color?: string
    name: string
    profiles: PartialProfile<Profile>[]
    defaults: any
    editable: boolean
}

/** A group as stored: only `id` and `name` are required. */
export type PartialProfileGroup<T extends ProfileGroup> = Omit<Omit<{
    [K in keyof T]?: T[K]
}, 'id'>, 'name'> & {
    id: string
    name: string
}

/**
 * Props of a profile editor's provider-specific part
 * ({@link ProfileProvider.settingsComponent}). The editor owns the profile as a
 * Solid store: read `profile`, write through `update`.
 */
export interface ProfileSettingsProps<P extends Profile> {
    profile: FullyDefined<P>
    /** Applies `fn` to the profile store. */
    update: (fn: (draft: FullyDefined<P>) => void) => void
    /**
     * Registers a hook that runs right before the editor saves the profile
     * (was `ProfileSettingsComponent.save()`). Returns an unregister function.
     */
    onSave: (hook: () => void) => () => void
    /** Flags an edit kept outside `profile` until an `onSave` hook applies it, so dismissing asks first */
    markChanged: () => void
}

/** @deprecated Angular-era instance shape; settings components are Solid components taking {@link ProfileSettingsProps} */
export interface ProfileSettingsComponent<P extends Profile, PP extends ProfileProvider<P>> {
    profile: FullyDefined<P>
    /** Runs before the profile is saved. */
    save?: () => void
}

/** A profile type, registered as a multi provider. `id` is the value of `Profile.type` it handles. */
export abstract class ProfileProvider<P extends Profile> {
    id: string
    name: string
    /** Title of the editor for a new profile, a translation key (`New SSH Connection`) */
    newProfileTitle?: string
    /** Solid component for this profile type's settings (may be `lazy()`) */
    settingsComponent?: Component<ProfileSettingsProps<P>>
    configDefaults: Pick<Profile, 'options'>

    /** Return the profiles this type offers without the user creating them, including templates for new ones. */
    abstract getBuiltinProfiles (): Promise<PartialProfile<P>[]>

    /** Return the tab to open for `profile`. Called each time the profile is launched in a tab. */
    abstract getNewTabParameters (profile: P): Promise<NewTabParameters<BaseTabComponent>>

    /** Starts a profile that opens no tab, such as an SSH connection kept only for its tunnels; true when it did */
    async launchWithoutTab (profile: P): Promise<boolean> {
        return false
    }

    /**
     * Ids of the profiles running without a tab right now. Call
     * {@link ProfileReconnectService.notifyRunningChanged} when they change.
     */
    getRunningProfileIds (): string[] {
        return []
    }

    /**
     * Ids of the profiles this one connects through, such as an SSH jump host. Its sessions wait
     * for theirs when they start at the same time ({@link ProfileStartupService})
     */
    getStartupDependencies (profile: P): string[] {
        return []
    }

    /** A default name derived from the profile's settings, such as its host; null if there is none. */
    getSuggestedName (profile: PartialProfile<P>): string|null {
        return null
    }

    /** One line saying what the profile connects to or runs, shown next to its name in lists. */
    abstract getDescription (profile: PartialProfile<P>): string

    /** Called when a profile is deleted, to clean up what is kept outside the config, such as stored secrets. */
    deleteProfile (profile: P): void { }
}

/**
 * Profiles that come from neither the config nor a plugin, such as those a Tabby Web administrator shares.
 * Read-only, in a folder of their own; their `type` names the {@link ProfileProvider} that opens them.
 */
export abstract class SharedProfileSource {
    /** New objects on every call: the lists write to them. A rejection leaves the other profiles listed */
    abstract getSharedProfiles (): Promise<PartialProfile<Profile>[]>
}

/** Base of providers whose profiles are connections. */
export abstract class ConnectableProfileProvider<P extends ConnectableProfile> extends ProfileProvider<P> {}

/** A provider that can also connect from a typed string such as `user@host:port`, without a saved profile. */
export abstract class QuickConnectProfileProvider<P extends ConnectableProfile> extends ConnectableProfileProvider<P> {
    /**
     * URL schemes (`ws`, `wss`) whose quick connect queries go to this provider, whichever
     * provider the query was typed for. See {@link ProfilesService.routeQuickConnect}
     */
    quickConnectSchemes: string[] = []

    /** Parse a typed query into an unsaved profile, or return null if it can't be understood. */
    abstract quickConnect (query: string): PartialProfile<P>|null

    /** The query that would reproduce `profile`, or null if it can't be written as one. */
    abstract intoQuickConnectString (profile: P): string|null

    /**
     * Points a copy of a quick connect profile ({@link Profile.isQuickConnect}) at `target`.
     * The port and user are only replaced when the target names them.
     */
    applyQuickConnectTarget (profile: PartialProfile<P>, target: QuickConnectTarget): PartialProfile<P> {
        const options: any = { ...profile.options, host: target.host }
        if (target.port !== undefined) {
            options.port = target.port
        }
        if (target.user !== undefined && 'user' in (this.configDefaults.options ?? {})) {
            options.user = target.user
        }
        return { ...profile, options, isQuickConnect: false }
    }

    /** Lines describing where a profile connects to and through what, shown before a quick connect */
    async getConnectionSummary (profile: P): Promise<string[]> {
        return [this.getDescription(profile)].filter(x => x)
    }

}
