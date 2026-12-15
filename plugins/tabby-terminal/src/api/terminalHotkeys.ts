import { Platform } from 'tabby-core'

/** What the editing hotkeys type, per platform where it differs */
const INPUT_HOTKEYS: Record<string, string|Partial<Record<Platform, string>>> = {
    'previous-word': {
        [Platform.Windows]: '\x1b[1;5D',
        [Platform.macOS]: '\x1bb',
        [Platform.Linux]: '\x1bb',
    },
    'next-word': {
        [Platform.Windows]: '\x1b[1;5C',
        [Platform.macOS]: '\x1bf',
        [Platform.Linux]: '\x1bf',
    },
    'delete-line': '\x1bw',
    'delete-previous-word': '\u0017',
    'delete-next-word': {
        [Platform.Windows]: '\x1bd\x1b[3;5~',
        [Platform.macOS]: '\x1bd',
        [Platform.Linux]: '\x1bd',
    },
    'insert-new-line': '\x1b\r',
}

export function isInputHotkey (hotkey: string): boolean {
    return Object.hasOwn(INPUT_HOTKEYS, hotkey)
}

/** The sequence an input hotkey types; undefined where a platform has none */
export function hotkeyInput (hotkey: string, platform: Platform): string|undefined {
    const input = INPUT_HOTKEYS[hotkey]
    return typeof input === 'string' ? input : input?.[platform]
}
