export interface HotkeyDescription {
    id: string
    name: string
    /** Fire again on the keyboard's auto-repeat while held (scrolling, tab switching); off by default */
    repeat?: boolean
}

export interface Hotkey {
    strokes: string[] | string; // may be a sequence of strokes
    isDuplicate: boolean;
}

/**
 * Extend to provide your own hotkeys. A corresponding [[ConfigProvider]]
 * must also provide the `hotkeys.foo` config options with the default values
 */
export abstract class HotkeyProvider {
    abstract provide (): Promise<HotkeyDescription[]>
}

/** @deprecated use [[HotkeyDescription]] */
export type IHotkeyDescription = HotkeyDescription
