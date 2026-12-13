const MODIFIERS: Record<string, string> = {
    Ctrl: 'Control',
    Control: 'Control',
    Shift: 'Shift',
    Alt: 'Alt',
    '⌥': 'Alt',
    Option: 'Alt',
    Meta: 'Super',
    Super: 'Super',
    Win: 'Super',
    Cmd: 'Super',
    Command: 'Super',
    '⌘': 'Super',
}

const KEYS: Record<string, string> = {
    '`': 'Backquote',
    '§': 'Backquote',
    'œ': 'Backquote',
    '-': 'Minus',
    '=': 'Equal',
    '[': 'BracketLeft',
    ']': 'BracketRight',
    '\\': 'Backslash',
    ';': 'Semicolon',
    '\'': 'Quote',
    ',': 'Comma',
    '.': 'Period',
    '/': 'Slash',
    Esc: 'Escape',
    Return: 'Enter',
    Del: 'Delete',
    Up: 'ArrowUp',
    Down: 'ArrowDown',
    Left: 'ArrowLeft',
    Right: 'ArrowRight',
}

/**
 * Translate Tabby's recorded keystroke (`Ctrl-Shift-Space`, `⌘-N`, `Ctrl--`) into the
 * accelerator syntax of `@tauri-apps/plugin-global-shortcut` (`Control+Shift+Space`).
 */
export function toTauriAccelerator (keystroke: string): string {
    const parts: string[] = []
    let rest = keystroke.trim()
    // A trailing `-` after a separator is the Minus key itself (`Ctrl--`)
    let trailingMinus = false
    if (rest.endsWith('--')) {
        trailingMinus = true
        rest = rest.slice(0, -2)
    } else if (rest === '-') {
        trailingMinus = true
        rest = ''
    }
    if (rest) {
        parts.push(...rest.split(/[-+]/))
    }
    if (trailingMinus) {
        parts.push('-')
    }
    if (!parts.length || parts.some(x => !x)) {
        throw new Error(`Invalid keystroke: ${keystroke}`)
    }

    const key = parts.pop()!
    const modifiers = parts.map(m => {
        const mapped = MODIFIERS[m]
        if (!mapped) {
            throw new Error(`Unknown modifier ${m} in ${keystroke}`)
        }
        return mapped
    })

    let mappedKey = KEYS[key] ?? key
    if (/^[a-z]$/.test(mappedKey)) {
        mappedKey = mappedKey.toUpperCase()
    }
    return [...modifiers, mappedKey].join('+')
}
