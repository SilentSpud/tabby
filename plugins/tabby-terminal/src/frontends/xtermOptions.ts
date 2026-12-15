import type { ITerminalOptions, ITheme, IWindowsPty } from '@xterm/xterm'
import { Platform, type TerminalColorScheme } from 'tabby-core'
import { generatePalette } from '../generatePalette'

const COLOR_NAMES = [
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
]

/** The `terminal` config section, as far as xterm's options come from it */
export interface XtermTerminalConfig {
    cursor: string
    cursorBlink: boolean
    altIsMeta: boolean
    rightClickSelectsWord: boolean
    scrollbackLines: number
    wordSeparator: string
    drawBoldTextInBrightColors: boolean
    fontWeight: ITerminalOptions['fontWeight']
    fontWeightBold: ITerminalOptions['fontWeightBold']
    minimumContrastRatio: number
    paletteGenerate: boolean
    paletteHarmonious: boolean
    unicodeWidth?: string
}

/** Options for a new xterm; `cols` and `rows` only when both are known */
export function initialXtermOptions (cols: number|undefined, rows: number|undefined, windowsPty: IWindowsPty|undefined): ITerminalOptions {
    return {
        // xterm rejects an undefined size (logging an error) rather than using its default
        ...cols && rows ? { cols, rows } : {},
        allowTransparency: true,
        allowProposedApi: true,
        overviewRuler: { width: 8 },
        windowsPty,
    }
}

/**
 * Every local terminal runs on a ConPTY; only the downloaded one reflows. `conpty` is the one the
 * session was spawned on; until known (or for a restored terminal) the setting decides.
 */
export function windowsPtyOptions (conpty: 'bundled'|'system'|undefined, bundledConfigured: boolean, windowsBuild: number|undefined, reflowBuild: number): IWindowsPty {
    const bundled = conpty ? conpty === 'bundled' : bundledConfigured
    return {
        backend: 'conpty',
        buildNumber: bundled ? reflowBuild : windowsBuild,
    }
}

/** The options configure() sets from the config, in the order it sets them */
export function xtermConfigOptions (config: XtermTerminalConfig, platform: Platform): ITerminalOptions {
    const options: ITerminalOptions = {
        cursorStyle: ({ beam: 'bar' }[config.cursor] || config.cursor) as ITerminalOptions['cursorStyle'],
        cursorBlink: config.cursorBlink,
        macOptionIsMeta: config.altIsMeta,
    }
    if (platform === Platform.macOS) {
        options.rightClickSelectsWord = config.rightClickSelectsWord
    }
    return {
        ...options,
        scrollback: config.scrollbackLines,
        wordSeparator: config.wordSeparator,
        drawBoldTextInBrightColors: config.drawBoldTextInBrightColors,
        fontWeight: config.fontWeight,
        fontWeightBold: config.fontWeightBold,
        minimumContrastRatio: config.minimumContrastRatio,
    }
}

export function xtermFontSizeOptions (fontSize: number, linePadding: number, zoom: number): { fontSize: number, lineHeight: number } {
    return {
        fontSize: fontSize * Math.pow(1.1, zoom),
        lineHeight: Math.max(1, (fontSize + linePadding * 2) / fontSize),
    }
}

export function xtermTheme (scheme: TerminalColorScheme, background: string, config: Pick<XtermTerminalConfig, 'paletteGenerate'|'paletteHarmonious'>): ITheme {
    const theme: ITheme = {
        foreground: scheme.foreground,
        selectionBackground: scheme.selection ?? '#88888888',
        selectionForeground: scheme.selectionForeground ?? undefined,
        background,
        cursor: scheme.cursor,
        cursorAccent: scheme.cursorAccent,
        overviewRulerBorder: '#00000000',
    }
    for (let i = 0; i < COLOR_NAMES.length; i++) {
        theme[COLOR_NAMES[i]] = scheme.colors[i]
    }
    if (config.paletteGenerate) {
        theme.extendedAnsi = generatePalette(scheme.colors, scheme.background, scheme.foreground, config.paletteHarmonious)
    }
    return theme
}

/** Grapheme clusters by default; Unicode 11 widths for hosts that count the old way */
export function unicodeWidthVersion (config: Pick<XtermTerminalConfig, 'unicodeWidth'>): '11'|'15-graphemes' {
    return config.unicodeWidth === '11' ? '11' : '15-graphemes'
}
