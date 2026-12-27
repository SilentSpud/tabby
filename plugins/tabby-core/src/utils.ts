import { _ } from './ui/i18n'
import { hostInfo } from './hostInfo'
import { NERD_FONT_MONO_FAMILY } from './nerdFont/families'

export const WIN_BUILD_CONPTY_SUPPORTED = 17692
export const WIN_BUILD_CONPTY_STABLE = 18309
export const WIN_BUILD_BUNDLED_CONPTY_SUPPORTED = 19041
export const WIN_BUILD_CONPTY_REFLOW_SUPPORTED = 21376
export const WIN_BUILD_WSL_EXE_DISTRO_FLAG = 17763
export const WIN_BUILD_WSL_EXE_CD_FLAG = 19041
export const WIN_BUILD_FLUENT_BG_SUPPORTED = 17063
export const WIN_BUILD_MICA_SUPPORTED = 22000

export function getWindows10Build (): number|undefined {
    return hostInfo.platform === 'win32' && parseFloat(hostInfo.release) >= 10 ? parseInt(hostInfo.release.split('.')[2]) : undefined
}

export function isWindowsBuild (build: number): boolean {
    const b = getWindows10Build()
    return b !== undefined && b >= build
}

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

export class ResettableTimeout {
    private id: any = null

    constructor (private fn: () => void, private timeout: number) {}

    set (timeout?: number): void {
        this.clear()
        this.id = setTimeout(this.fn, timeout ?? this.timeout)
    }

    clear (): void {
        if (this.id) {
            clearTimeout(this.id)
        }
    }
}

export const TAB_COLORS = [
    { name: _('No color'), value: null },
    { name: _('Blue'), value: '#0275d8' },
    { name: _('Green'), value: '#5cb85c' },
    { name: _('Orange'), value: '#f0ad4e' },
    { name: _('Purple'), value: '#613d7c' },
    { name: _('Red'), value: '#d9534f' },
    { name: _('Yellow'), value: '#ffd500' },
]

export function serializeFunction <T extends (...args: any[]) => Promise<any>> (fn: T): T {
    let queue = Promise.resolve()
    return ((...args) => {
        const res = queue.then(() => fn(...args))
        queue = res.catch(() => null)
        return res
    }) as T
}
