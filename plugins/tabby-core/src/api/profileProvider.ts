/* eslint-disable @typescript-eslint/no-unused-vars */
import type { Component } from 'solid-js'
import type { BaseTabComponent } from '../components/baseTab.component'
import type { NewTabParameters } from '../services/tabs.service'
import type { FullyDefined } from '../services/config.service'
import type { QuickConnectTarget } from '../services/quickConnectTarget'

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
    /** Open again when Tabby starts if it was open when Tabby closed ([[ProfileReconnectService]]) */
    reconnectOnStart: boolean

    weight: number
    isBuiltin: boolean
    isTemplate: boolean
    /** Has no host of its own: opening it asks for one and connects with the rest of its settings */
    isQuickConnect: boolean
}

export interface ConnectableProfile extends Profile {
    clearServiceMessagesOnConnect: boolean
}

export type PartialProfile<T extends Profile> = Omit<Omit<Omit<{
    [K in keyof T]?: T[K]
}, 'options'>, 'type'>, 'name'> & {
    type: string
    name: string
    options?: {
        [K in keyof T['options']]?: T['options'][K]
    }
}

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

export type PartialProfileGroup<T extends ProfileGroup> = Omit<Omit<{
    [K in keyof T]?: T[K]
}, 'id'>, 'name'> & {
    id: string
    name: string
}

/**
 * Props of a profile editor's provider-specific part
 * ([[ProfileProvider.settingsComponent]]). The editor owns the profile as a
 * Solid store: read `profile`, write through `update`.
 */
export interface ProfileSettingsProps<P extends Profile> {
    profile: FullyDefined<P>
    update: (fn: (draft: FullyDefined<P>) => void) => void
    /**
     * Registers a hook that runs right before the editor saves the profile
     * (was `ProfileSettingsComponent.save()`). Returns an unregister function.
     */
    onSave: (hook: () => void) => () => void
    /** Flags an edit kept outside `profile` until an `onSave` hook applies it, so dismissing asks first */
    markChanged: () => void
}

/** @deprecated Angular-era instance shape; settings components are Solid components taking [[ProfileSettingsProps]] */
export interface ProfileSettingsComponent<P extends Profile, PP extends ProfileProvider<P>> {
    profile: FullyDefined<P>
    save?: () => void
}

export abstract class ProfileProvider<P extends Profile> {
    id: string
    name: string
    /** Title of the editor for a new profile, a translation key (`New SSH Connection`) */
    newProfileTitle?: string
    /** Solid component for this profile type's settings (may be `lazy()`) */
    settingsComponent?: Component<ProfileSettingsProps<P>>
    configDefaults: Pick<Profile, 'options'>

    abstract getBuiltinProfiles (): Promise<PartialProfile<P>[]>

    abstract getNewTabParameters (profile: P): Promise<NewTabParameters<BaseTabComponent>>

    /** Starts a profile that opens no tab, such as an SSH connection kept only for its tunnels; true when it did */
    async launchWithoutTab (profile: P): Promise<boolean> {
        return false
    }

    /**
     * Ids of the profiles running without a tab right now. Call
     * [[ProfileReconnectService.notifyRunningChanged]] when they change.
     */
    getRunningProfileIds (): string[] {
        return []
    }

    /**
     * Ids of the profiles this one connects through, such as an SSH jump host. Its sessions wait
     * for theirs when they start at the same time ([[ProfileStartupService]])
     */
    getStartupDependencies (profile: P): string[] {
        return []
    }

    getSuggestedName (profile: PartialProfile<P>): string|null {
        return null
    }

    abstract getDescription (profile: PartialProfile<P>): string

    deleteProfile (profile: P): void { }
}

/**
 * Profiles that come from neither the config nor a plugin, such as those a Tabby Web administrator shares.
 * Read-only, in a folder of their own; their `type` names the [[ProfileProvider]] that opens them.
 */
export abstract class SharedProfileSource {
    /** New objects on every call: the lists write to them. A rejection leaves the other profiles listed */
    abstract getSharedProfiles (): Promise<PartialProfile<Profile>[]>
}

export abstract class ConnectableProfileProvider<P extends ConnectableProfile> extends ProfileProvider<P> {}

export abstract class QuickConnectProfileProvider<P extends ConnectableProfile> extends ConnectableProfileProvider<P> {
    /**
     * URL schemes (`ws`, `wss`) whose quick connect queries go to this provider, whichever
     * provider the query was typed for. See [[ProfilesService.routeQuickConnect]]
     */
    quickConnectSchemes: string[] = []

    abstract quickConnect (query: string): PartialProfile<P>|null

    abstract intoQuickConnectString (profile: P): string|null

    /**
     * Points a copy of a quick connect profile ([[Profile.isQuickConnect]]) at `target`.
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
