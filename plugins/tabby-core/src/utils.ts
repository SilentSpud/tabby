import { _ } from './ui/i18n'
import { hostInfo } from './hostInfo'
import { NERD_FONT_MONO_FAMILY } from './nerdFont/families'

/** First Windows build with ConPTY. */
export const WIN_BUILD_CONPTY_SUPPORTED = 17692
/** First Windows build whose ConPTY is considered stable. */
export const WIN_BUILD_CONPTY_STABLE = 18309
/** First Windows build on which the downloaded ConPTY is used. */
export const WIN_BUILD_BUNDLED_CONPTY_SUPPORTED = 19041
/** First Windows build whose ConPTY handles line reflow. */
export const WIN_BUILD_CONPTY_REFLOW_SUPPORTED = 21376
/** First Windows build where `wsl.exe` takes `-d`. */
export const WIN_BUILD_WSL_EXE_DISTRO_FLAG = 17763
/** First Windows build where `wsl.exe` takes `--cd`. */
export const WIN_BUILD_WSL_EXE_CD_FLAG = 19041
/** First Windows build with Fluent (acrylic) window backgrounds. */
export const WIN_BUILD_FLUENT_BG_SUPPORTED = 17063
/** First Windows build with the Mica backdrop. */
export const WIN_BUILD_MICA_SUPPORTED = 22000

/** The Windows build number on Windows 10 and later, otherwise undefined. */
export function getWindows10Build (): number|undefined {
    return hostInfo.platform === 'win32' && parseFloat(hostInfo.release) >= 10 ? parseInt(hostInfo.release.split('.')[2]) : undefined
}

/** Whether this is Windows at least at `build`. */
export function isWindowsBuild (build: number): boolean {
    const b = getWindows10Build()
    return b !== undefined && b >= build
}

/** The CSS `font-family` for the terminal: configured fonts, then the bundled symbol font and monospace fallbacks. */
export function getCSSFontFamily (config: any): string {
    let fonts: string[] = config.terminal.font.split(',').map(x => x.trim().replaceAll('"', ''))
    if (config.terminal.fallbackFont) {
        fonts.push(config.terminal.fallbackFont)
    }
    // Bundled, so prompts and TUIs drawing Nerd Font glyphs work without a patched font installed
    if (config.terminal.nerdFontSymbols !== false) {
        fonts.push(NERD_FONT_MONO_FAMILY)
    }
    fonts.push('monospace-fallback')
    fonts.push('monospace')
    fonts = fonts.map(x => `"${x}"`)
    return fonts.join(', ')
}

/**
 * @deprecated There is no Angular zone any more; returns `promise` as is.
 * Kept for plugins that wrapped promises to trigger change detection.
 */
export function wrapPromise <T> (_zone: unknown, promise: Promise<T>): Promise<T> {
    return promise
}

/**
 * Structural equality for JSON-like data (config values, color schemes, xterm themes): same own
 * enumerable keys, arrays only equal arrays, leaves compared with `==` like the `deep-equal`
 * package's default (non-strict) mode, which this replaces.
 */
export function deepEqual (a: unknown, b: unknown): boolean {
    if (a === b) {
        return true
    }
    const aIsObject = typeof a === 'object' && a !== null
    const bIsObject = typeof b === 'object' && b !== null
    if (!aIsObject || !bIsObject) {
        // eslint-disable-next-line eqeqeq
        return !aIsObject && !bIsObject && a == b
    }
    if (Array.isArray(a) !== Array.isArray(b)) {
        return false
    }
    const aKeys = Object.keys(a)
    if (aKeys.length !== Object.keys(b).length) {
        return false
    }
    for (const key of aKeys) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEqual(a[key], b[key])) {
            return false
        }
    }
    return true
}

/** A `setTimeout` that can be restarted and cancelled. */
export class ResettableTimeout {
    private id: any = null

    constructor (private fn: () => void, private timeout: number) {}

    /** (Re)starts the timer, with `timeout` ms overriding the constructor's. */
    set (timeout?: number): void {
        this.clear()
        this.id = setTimeout(this.fn, timeout ?? this.timeout)
    }

    /** Cancels a pending timer. */
    clear (): void {
        if (this.id) {
            clearTimeout(this.id)
        }
    }
}

/** The colors offered for tabs; `name` is a translation key. */
export const TAB_COLORS = [
    { name: _('No color'), value: null },
    { name: _('Blue'), value: '#0275d8' },
    { name: _('Green'), value: '#5cb85c' },
    { name: _('Orange'), value: '#f0ad4e' },
    { name: _('Purple'), value: '#613d7c' },
    { name: _('Red'), value: '#d9534f' },
    { name: _('Yellow'), value: '#ffd500' },
]

/**
 * Wraps an async function so calls run one at a time, in order.
 * @typeParam T - The function being wrapped, whose type is kept.
 */
export function serializeFunction <T extends (...args: any[]) => Promise<any>> (fn: T): T {
    let queue = Promise.resolve()
    return ((...args) => {
        const res = queue.then(() => fn(...args))
        queue = res.catch(() => null)
        return res
    }) as T
}
