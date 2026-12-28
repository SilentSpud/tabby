import type { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { LigaturesAddon } from '@xterm/addon-ligatures'
import { ISearchOptions, SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SerializeAddon } from '@xterm/addon-serialize'
import { ImageAddon, type IImageAddonOptions } from '@xterm/addon-image'
import { WebFontsAddon } from '@xterm/addon-web-fonts'
import { ProgramStatusAddon } from '@xterm/addon-program-status'
import type { ConfigService, TabStatus, TranslateService } from 'tabby-core'
import { UnicodeGraphemesAddon } from '../vendor/unicode-graphemes/UnicodeGraphemesAddon'
import { summarizeProgramStatus } from './programStatus'
import { SearchOptions, SearchState } from './frontend'
import { unicodeWidthVersion } from './xtermOptions'

/**
 * Limits for SIXEL and iTerm2 inline images, which come from untrusted program output.
 * Each terminal keeps its own image storage, so it is kept well below the addon's 128 MB default.
 */
const IMAGE_ADDON_OPTIONS: IImageAddonOptions = {
    pixelLimit: 4096 * 4096,
    storageLimit: 32,
    sixelSizeLimit: 8 * 1024 * 1024,
    iipSizeLimit: 8 * 1024 * 1024,
}

/** The addons of an XTermFrontend's current xterm, loaded again on each one it creates */
export class XtermAddons {
    fit!: FitAddon
    serialize!: SerializeAddon
    search!: SearchAddon
    searchState: SearchState = { resultCount: 0 }
    image?: ImageAddon
    webFonts!: WebFontsAddon
    programStatus?: ProgramStatusAddon
    ligatures?: LigaturesAddon
    private ligaturesLoading = false
    /** A count of relayouts so only the latest redraws */
    private webFontsGeneration = 0

    constructor (
        private config: ConfigService,
        private translate: TranslateService,
    ) { }

    /** Everything but search, which needs an opened xterm ({@link loadSearch}) */
    load (xterm: Terminal, onProgramStatus: (status: TabStatus|null) => void): void {
        this.fit = new FitAddon()
        this.serialize = new SerializeAddon()
        this.search = new SearchAddon()
        xterm.loadAddon(this.fit)
        xterm.loadAddon(this.serialize)
        xterm.loadAddon(new Unicode11Addon())
        xterm.loadAddon(new UnicodeGraphemesAddon())
        this.applyUnicodeWidth(xterm)
        // Relayout by hand once the font family is set, see XTermFrontend.attach()
        this.webFonts = new WebFontsAddon(false)
        xterm.loadAddon(this.webFonts)

        // Loaded only where it is shown: the addon tells programs that ask that their status is visible
        if (this.config.store.terminal.programStatus !== false) {
            this.programStatus = new ProgramStatusAddon()
            xterm.loadAddon(this.programStatus)
            const describe = (state: string) => ({
                working: this.translate.instant('Working'),
                blocked: this.translate.instant('Waiting for you'),
                error: this.translate.instant('Failed'),
                done: this.translate.instant('Done'),
            })[state] ?? state
            this.programStatus.onChange(records => {
                onProgramStatus(summarizeProgramStatus(records, describe))
            })
        }

        this.image = undefined
        if (this.config.store.terminal.sixel) {
            this.image = new ImageAddon(IMAGE_ADDON_OPTIONS)
            xterm.loadAddon(this.image)
        }
    }

    /** Fresh, unloaded addons for the stand-in of an unloaded xterm; the program status addon stays */
    reset (): void {
        this.ligatures = undefined
        this.searchState = { resultCount: 0 }
        this.fit = new FitAddon()
        this.serialize = new SerializeAddon()
        this.search = new SearchAddon()
        this.image = undefined
    }

    loadSearch (xterm: Terminal): void {
        xterm.loadAddon(this.search)
        this.search.onDidChangeResults(state => {
            this.searchState = state
        })
    }

    findNext (term: string, options?: SearchOptions): SearchState {
        return this.searchResult(this.search.findNext(term, this.searchOptions(options)))
    }

    findPrevious (term: string, options?: SearchOptions): SearchState {
        return this.searchResult(this.search.findPrevious(term, this.searchOptions(options)))
    }

    /** Off by default and ~180 KB (a font parser): loaded only when enabled */
    loadLigatures (xterm: () => Terminal, disposed: () => boolean): void {
        if (this.ligatures || this.ligaturesLoading) {
            return
        }
        this.ligaturesLoading = true
        import('@xterm/addon-ligatures').then(({ LigaturesAddon }) => {
            if (disposed()) {
                return
            }
            this.ligatures = new LigaturesAddon()
            xterm().loadAddon(this.ligatures)
        }).catch(error => {
            console.error('Could not load the ligatures addon:', error)
        }).finally(() => {
            this.ligaturesLoading = false
        })
    }

    applyUnicodeWidth (xterm: Terminal): void {
        const version = unicodeWidthVersion(this.config.store.terminal)
        if (xterm.unicode.activeVersion !== version) {
            xterm.unicode.activeVersion = version
        }
    }

    /**
     * Web fonts (the bundled Nerd Font fallback among them) only download once something asks for
     * them; xterm measures and draws with a stand-in until then. `redraw` runs for the latest call only
     */
    relayoutWebFonts (xterm: () => Terminal, fontFamily: () => string|undefined, disposed: () => boolean, redraw: () => void): void {
        const generation = ++this.webFontsGeneration
        this.webFonts.relayout().then(() => {
            if (disposed()) {
                return
            }
            // relayout() ends by setting the family it read at the start, which may since have changed
            const family = fontFamily()
            if (family && xterm().options.fontFamily !== family) {
                xterm().options.fontFamily = family
            }
            if (generation === this.webFontsGeneration) {
                redraw()
            }
        }, () => null)
    }

    private searchOptions (options?: SearchOptions): ISearchOptions {
        return {
            ...options,
            decorations: {
                matchOverviewRuler: '#888888',
                activeMatchColorOverviewRuler: '#ffff00',
                matchBackground: '#888888',
                activeMatchBackground: '#ffff00',
            },
        }
    }

    private searchResult (result: boolean): SearchState {
        if (!result) {
            return { resultCount: 0 }
        }
        return this.searchState
    }
}
