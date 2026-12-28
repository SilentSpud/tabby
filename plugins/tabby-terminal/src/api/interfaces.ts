import { ConnectableProfile, Profile, TerminalColorScheme } from 'tabby-core'

/** A terminal size in character cells. */
export interface ResizeEvent {
    columns: number
    rows: number
}

/** A profile opened in a terminal tab. A null `terminalColorScheme` uses the app's scheme. */
export interface BaseTerminalProfile extends Profile {
    terminalColorScheme: TerminalColorScheme | null
}

/** A terminal profile whose session connects to something and can reconnect, as SSH and serial profiles do. */
export interface ConnectableTerminalProfile extends BaseTerminalProfile, ConnectableProfile {}
