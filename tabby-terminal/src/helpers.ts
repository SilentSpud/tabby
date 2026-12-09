import { ConfigService, ThemesService, Theme, TerminalColorScheme } from 'tabby-core'

function getActiveTerminalTheme (
    themes: ThemesService,
): { appTheme: Theme, appColorScheme: TerminalColorScheme } {
    const appTheme = themes.findCurrentTheme()
    const appColorScheme = themes._getActiveColorScheme()

    return { appTheme, appColorScheme }
}

export function getTerminalBackgroundColor (
    config: ConfigService,
    themes: ThemesService,
    scheme: TerminalColorScheme | null,
): string|null {
    const { appTheme, appColorScheme } = getActiveTerminalTheme(themes)

    // Use non transparent background when:
    // - legacy theme and user choses colorScheme based BG
    // - or new theme but profile-specific scheme is used
    const shouldUseCSBackground =
        !appTheme.followsColorScheme && config.store.terminal.background === 'colorScheme'
        || appTheme.followsColorScheme && scheme?.name !== appColorScheme.name

    return shouldUseCSBackground && scheme ? scheme.background : null
}

export function getXtermBackgroundColor (
    config: ConfigService,
    themes: ThemesService,
    scheme: TerminalColorScheme | null,
): string {
    const configuredBackground = getTerminalBackgroundColor(config, themes, scheme)
    if (configuredBackground) {
        return configuredBackground
    }

    // Keep terminal surface transparent when window vibrancy is enabled,
    // so the OS acrylic/blur effect is visible inside the terminal area too.
    if (config.store.appearance?.vibrancy) {
        return '#00000000'
    }

    const { appTheme, appColorScheme } = getActiveTerminalTheme(themes)
    return appTheme.followsColorScheme ? appColorScheme.background : appTheme.terminalBackground
}

export function normalizePasteLineEndings (data: string): string {
    return data.replace(/\r?\n/g, '\r')
}

// ESC [ 200~ / ESC [ 201~, and the same with the 8-bit CSI (U+009B)
// eslint-disable-next-line no-control-regex -- matches escape sequences on purpose
const PASTE_BRACKET_MARKER = /(?:\x1b\[|\x9b)20[01]~/g

/**
 * Wraps pasted text in bracketed-paste markers. Markers inside the text are
 * removed first: an embedded `ESC [201~` would end the paste early and the
 * shell would run whatever follows as typed input - clipboard contents can
 * come from a web page or from a remote program through OSC 52.
 */
export function bracketPaste (data: string): string {
    let previous: string
    do {
        previous = data
        data = data.replace(PASTE_BRACKET_MARKER, '')
    } while (data !== previous)
    return `\x1b[200~${data}\x1b[201~`
}
