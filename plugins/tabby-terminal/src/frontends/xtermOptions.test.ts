import { afterEach, describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import { Terminal } from '@xterm/xterm'
import { ConfigService, Platform, WIN_BUILD_CONPTY_REFLOW_SUPPORTED, bootstrapPlugins, type TerminalColorScheme } from 'tabby-core'
import { BOOTSTRAP_DATA } from '../../../../frontend/src/boot/boot'
import { builtinPlugins } from '../../../../frontend/src/builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from '../../../../frontend/src/platform/browser'
import { hostInfo, setHostInfo } from '../../../tabby-core/src/hostInfo'
import {
    XtermTerminalConfig, initialXtermOptions, unicodeWidthVersion, windowsPtyOptions, xtermConfigOptions,
    xtermFontSizeOptions, xtermTheme,
} from './xtermOptions'

const config: XtermTerminalConfig = {
    cursor: 'block',
    cursorBlink: true,
    altIsMeta: false,
    rightClickSelectsWord: true,
    scrollbackLines: 25000,
    wordSeparator: ' ()',
    drawBoldTextInBrightColors: true,
    fontWeight: 400,
    fontWeightBold: 700,
    minimumContrastRatio: 4,
    paletteGenerate: false,
    paletteHarmonious: false,
}

const scheme: TerminalColorScheme = {
    name: 'Test',
    foreground: '#ffffff',
    background: '#000000',
    cursor: '#cccccc',
    colors: Array.from({ length: 16 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`),
}

describe('initialXtermOptions', () => {
    it('sets a size only when both dimensions are known', () => {
        expect(initialXtermOptions(80, 24, undefined)).toMatchObject({ cols: 80, rows: 24 })
        expect(initialXtermOptions(80, undefined, undefined)).not.toHaveProperty('cols')
        expect(initialXtermOptions(undefined, undefined, undefined)).not.toHaveProperty('rows')
    })
})

describe('windowsPtyOptions', () => {
    it('reports the reflow build only for the bundled ConPTY', () => {
        expect(windowsPtyOptions('bundled', true, 19041, 21376)).toEqual({ backend: 'conpty', buildNumber: 21376 })
        expect(windowsPtyOptions('bundled', false, 19041, 21376)).toEqual({ backend: 'conpty', buildNumber: 21376 })
    })

    it('trusts the ConPTY the session got over the setting', () => {
        // Elevated, not downloaded yet, or the DLL failed to load
        expect(windowsPtyOptions('system', true, 19041, 21376)).toEqual({ backend: 'conpty', buildNumber: 19041 })
        expect(windowsPtyOptions('system', false, 19045, 21376)).toEqual({ backend: 'conpty', buildNumber: 19045 })
    })

    it('falls back to the setting until the session reports', () => {
        expect(windowsPtyOptions(undefined, true, 19041, 21376)).toEqual({ backend: 'conpty', buildNumber: 21376 })
        expect(windowsPtyOptions(undefined, false, 19041, 21376)).toEqual({ backend: 'conpty', buildNumber: 19041 })
    })
})

describe('XTermFrontend windowsPty', () => {
    const savedHostInfo = { ...hostInfo }
    afterEach(() => {
        setHostInfo(savedHostInfo)
        vi.restoreAllMocks()
        document.body.innerHTML = ''
    })

    it('follows the ConPTY the session got, also after an unload', async () => {
        setHostInfo({ platform: 'win32', release: '10.0.19045' })
        localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\nterminal:\n  useConPTY: true\n  sixel: false\n')
        const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
            providers: [{ provide: BOOTSTRAP_DATA, useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' } }],
        })
        await lastValueFrom(injector.get(ConfigService).ready$)
        // xterm can't open in jsdom (no 2D canvas)
        vi.spyOn(Terminal.prototype, 'open').mockImplementation(() => undefined)
        window.ResizeObserver ??= class { observe () { } unobserve () { } disconnect () { } }
        const { XTermFrontend } = await import('./xtermFrontend')
        const frontend = new XTermFrontend(injector)

        // Until the session reports, the setting decides
        expect(frontend.xterm.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: WIN_BUILD_CONPTY_REFLOW_SUPPORTED })
        frontend.setConpty('system')
        expect(frontend.xterm.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: 19045 })

        frontend.xterm.resize(60, 12)
        const host = document.createElement('div')
        document.body.append(host)
        await frontend.attach(host, { terminalColorScheme: null } as any)
        await frontend.write('line\r\n$ ')
        const old = frontend.xterm
        expect(await frontend.unload()).toBe(true)
        frontend.reactivate()
        await vi.waitFor(() => expect(frontend.isUnloaded).toBe(false))
        expect(frontend.xterm).not.toBe(old)
        expect(frontend.xterm.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: 19045 })

        frontend.setConpty('bundled')
        expect(frontend.xterm.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: WIN_BUILD_CONPTY_REFLOW_SUPPORTED })
        frontend.destroy()
        injector.destroy()
    })
})

describe('xtermConfigOptions', () => {
    it('maps the config to xterm options', () => {
        expect(xtermConfigOptions(config, Platform.Linux)).toEqual({
            cursorStyle: 'block',
            cursorBlink: true,
            macOptionIsMeta: false,
            scrollback: 25000,
            wordSeparator: ' ()',
            drawBoldTextInBrightColors: true,
            fontWeight: 400,
            fontWeightBold: 700,
            minimumContrastRatio: 4,
        })
    })

    it('calls the beam cursor a bar', () => {
        expect(xtermConfigOptions({ ...config, cursor: 'beam' }, Platform.Linux).cursorStyle).toBe('bar')
        expect(xtermConfigOptions({ ...config, cursor: 'underline' }, Platform.Linux).cursorStyle).toBe('underline')
    })

    it('sets rightClickSelectsWord only on macOS', () => {
        expect(xtermConfigOptions(config, Platform.macOS).rightClickSelectsWord).toBe(true)
        expect(xtermConfigOptions(config, Platform.Windows)).not.toHaveProperty('rightClickSelectsWord')
    })
})

describe('xtermFontSizeOptions', () => {
    it('scales the size by 10% per zoom step and keeps the line height at least 1', () => {
        expect(xtermFontSizeOptions(10, 0, 0)).toEqual({ fontSize: 10, lineHeight: 1 })
        expect(xtermFontSizeOptions(10, 0, 2).fontSize).toBeCloseTo(12.1)
        expect(xtermFontSizeOptions(10, 5, 0).lineHeight).toBe(2)
        expect(xtermFontSizeOptions(10, -2, 0).lineHeight).toBe(1)
    })
})

describe('xtermTheme', () => {
    it('maps the scheme and its 16 colors', () => {
        const theme = xtermTheme(scheme, '#123456', config)
        expect(theme).toMatchObject({
            foreground: '#ffffff',
            background: '#123456',
            cursor: '#cccccc',
            selectionBackground: '#88888888',
            black: '#000000',
            brightWhite: '#00000f',
        })
        expect(theme.extendedAnsi).toBeUndefined()
    })

    it('generates the extended palette when asked', () => {
        const theme = xtermTheme(scheme, '#000000', { paletteGenerate: true, paletteHarmonious: false })
        expect(theme.extendedAnsi?.length).toBeGreaterThan(0)
    })
})

describe('unicodeWidthVersion', () => {
    it('uses grapheme clusters unless Unicode 11 is configured', () => {
        expect(unicodeWidthVersion({})).toBe('15-graphemes')
        expect(unicodeWidthVersion({ unicodeWidth: '11' })).toBe('11')
    })
})
