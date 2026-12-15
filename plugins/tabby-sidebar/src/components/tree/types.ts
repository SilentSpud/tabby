import type { PartialProfile, PartialProfileGroup, Profile, ProfileGroup } from 'tabby-core'
import type { SSHTabComponent } from '../../host'

export interface CollapsableProfileGroup extends ProfileGroup {
    collapsed: boolean
    children: PartialProfileGroup<CollapsableProfileGroup>[]
}

export type TreeGroup = PartialProfileGroup<CollapsableProfileGroup>
export type AnyGroup = PartialProfileGroup<ProfileGroup>
export type AnyProfile = PartialProfile<Profile>

export type ProfileConnectionStatus = 'connected' | 'error'

/** Tabs that carry a launching profile and a live session (BaseTerminalTabComponent), duck-typed */
export interface ProfileBackedTab {
    profile?: { id?: string, name?: string, icon?: string, color?: string }
    session?: unknown
}

/** A row of "Active tunnels": one live port forward and the session carrying it */
export interface ActiveTunnel {
    /** Null for a tunnels-only connection, which has no tab: the row opens the profile's tunnels */
    tab: SSHTabComponent|null
    /** The tunnels-only connection's profile, when `tab` is null */
    profileId: string|null
    sessionName: string
    /** The forward's description when it has one, else `detail` */
    label: string
    /** `L 127.0.0.1:8181 → localhost:8181` */
    detail: string
    /** Only a Local forward has a page to open */
    url: string|null
    /**
     * `waiting`: remembered from a session that just died, kept while it may
     * come back. `lost`: a forward a reconnected session did not remount, as
     * Tabby only replays the profile's own forwards.
     */
    state: 'live'|'waiting'|'lost'
    tooltip: string
    /** `tunnelKey()`, to match rows across a reconnection */
    key: string
}

/** A row of "Active sessions": a live SSH tab, split panes flattened */
export interface ActiveSession {
    tab: SSHTabComponent
    /** The tab's rename, else the profile's name, else the tab title (quick connect) */
    name: string
    icon: string
    color: string|null
    title: string
    focused: boolean
}

/** A tunnels-only connection (`proxyOnly` profile) in "Active sessions": it has no tab */
export interface TunnelSessionRow {
    profileId: string
    name: string
    icon: string
    color: string|null
    connected: boolean
    forwardCount: number
    tooltip: string
}
