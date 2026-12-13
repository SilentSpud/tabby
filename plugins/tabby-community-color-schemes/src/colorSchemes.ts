import { Injectable } from 'tabby-core'
import { TerminalColorSchemeProvider, TerminalColorScheme } from 'tabby-terminal'

/** The schemes in `schemes/`, parsed on first use from a lazily loaded chunk */
@Injectable()
export class ColorSchemes extends TerminalColorSchemeProvider {
    private schemes: Promise<TerminalColorScheme[]>|null = null

    getSchemes (): Promise<TerminalColorScheme[]> {
        this.schemes ??= import('./schemes').then(x => x.loadBundledSchemes())
        return this.schemes
    }
}
