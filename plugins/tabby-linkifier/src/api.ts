import type { BaseTerminalTabComponent } from 'tabby-terminal'

/** A kind of clickable text in terminals. Subclass it with a `regex` and provide it as a `multi` `LinkHandler`. */
export abstract class LinkHandler {
    regex: RegExp
    priority = 1

    /** Turns the matched text into what `verify()` and `handle()` receive, e.g. a relative path into an absolute one */
    convert (uri: string, _tab?: BaseTerminalTabComponent<any>): Promise<string>|string {
        return uri
    }

    /** Return false to pass the converted link on to the next handler */
    verify (_uri: string, _tab?: BaseTerminalTabComponent<any>): Promise<boolean>|boolean {
        return true
    }

    /** Opens the link; called when the user clicks it with the configured modifier key held */
    abstract handle (uri: string, tab?: BaseTerminalTabComponent<any>): void

    private _fullMatchRegex: RegExp | null = null
    /** `regex` anchored at both ends: a clicked link goes only to handlers whose pattern covers all of it */
    get fullMatchRegex (): RegExp {
        if (!this._fullMatchRegex) {
            this._fullMatchRegex = new RegExp(`^${this.regex.source}$`)
        }
        return this._fullMatchRegex
    }
}
