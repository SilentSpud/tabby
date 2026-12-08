/* eslint-disable @typescript-eslint/no-type-alias */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-empty-function */
import type { Component } from 'solid-js'
import type { BaseTabComponent } from '../components/baseTab.component'
import type { NewTabParameters } from '../services/tabs.service'
import type { FullyDefined } from '../services/config.service'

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

    weight: number
    isBuiltin: boolean
    isTemplate: boolean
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
}

/** @deprecated Angular-era instance shape; settings components are Solid components taking [[ProfileSettingsProps]] */
export interface ProfileSettingsComponent<P extends Profile, PP extends ProfileProvider<P>> { // eslint-disable-line @typescript-eslint/no-unused-vars
    profile: FullyDefined<P>
    save?: () => void
}

export abstract class ProfileProvider<P extends Profile> {
    id: string
    name: string
    /** Solid component for this profile type's settings (may be `lazy()`) */
    settingsComponent?: Component<ProfileSettingsProps<P>>
    configDefaults: Pick<Profile, 'options'>

    abstract getBuiltinProfiles (): Promise<PartialProfile<P>[]>

    abstract getNewTabParameters (profile: P): Promise<NewTabParameters<BaseTabComponent>>

    getSuggestedName (profile: PartialProfile<P>): string|null {
        return null
    }

    abstract getDescription (profile: PartialProfile<P>): string

    deleteProfile (profile: P): void { }
}

export abstract class ConnectableProfileProvider<P extends ConnectableProfile> extends ProfileProvider<P> {}

export abstract class QuickConnectProfileProvider<P extends ConnectableProfile> extends ConnectableProfileProvider<P> {

    abstract quickConnect (query: string): PartialProfile<P>|null

    abstract intoQuickConnectString (profile: P): string|null

}
