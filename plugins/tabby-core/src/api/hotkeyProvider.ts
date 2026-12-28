/** A bindable action; `id` is the key under `hotkeys` in the config. */
export interface HotkeyDescription {
    id: string
    name: string
    /** Fire again on the keyboard's auto-repeat while held (scrolling, tab switching); off by default */
    repeat?: boolean
}

/** A configured key binding. `isDuplicate` marks one that is bound to more than one action. */
export interface Hotkey {
    strokes: string[] | string; // may be a sequence of strokes
    isDuplicate: boolean;
}

/**
 * Extend to provide your own hotkeys. A corresponding {@link ConfigProvider}
 * must also provide the `hotkeys.foo` config options with the default values
 */
export abstract class HotkeyProvider {
    /** Return the actions this plugin lets users bind. */
    abstract provide (): Promise<HotkeyDescription[]>
}

/** @deprecated use {@link HotkeyDescription} */
export type IHotkeyDescription = HotkeyDescription
