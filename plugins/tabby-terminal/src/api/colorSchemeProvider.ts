import { TerminalColorScheme } from 'tabby-core'

/**
 * Extend to add more terminal color schemes
 */
export abstract class TerminalColorSchemeProvider {
    /** Return the schemes to offer; called each time a scheme picker is shown, and the results of all providers are merged. */
    abstract getSchemes (): Promise<TerminalColorScheme[]>
}
