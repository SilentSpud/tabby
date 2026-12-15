/**
 * Link matching and dispatch, free of terminal and DI imports so that it can
 * be tested on its own. `LinkHighlighterDecorator` wires it to xterm.
 */

/** The parts of `LinkHandler` the matching logic uses */
export interface LinkHandlerLike<T = unknown> {
    regex: RegExp
    fullMatchRegex: RegExp
    convert (uri: string, tab?: T): Promise<string>|string
    verify (uri: string, tab?: T): Promise<boolean>|boolean
    handle (uri: string, tab?: T): void
}

/** One regex matching any handler's links, or null if a handler's pattern is invalid */
export function buildLinkRegex (handlers: { regex: RegExp }[]): RegExp|null {
    const regexSource = handlers.map(x => `(${x.regex.source})`).join('|')
    try {
        return new RegExp(regexSource)
    } catch (error) {
        console.error('Could not build regex for your link handlers:', error)
        console.error('Regex source was:', regexSource)
        return null
    }
}

/** Gives the link to the first handler that fully matches and accepts it; returns whether one did */
export async function dispatchLink<T> (handlers: LinkHandlerLike<T>[], uri: string, tab?: T): Promise<boolean> {
    for (const handler of handlers) {
        if (!handler.fullMatchRegex.test(uri)) {
            continue
        }
        const converted = await handler.convert(uri, tab)
        if (!await handler.verify(converted, tab)) {
            continue
        }
        handler.handle(converted, tab)
        return true
    }
    return false
}

/**
 * For OSC 8 hyperlinks (xterm's `linkHandler`): only http(s) and local
 * `file:` URLs. A `file:` URL with a host is a UNC path - opening it would
 * reach out over SMB to a server the remote side chose.
 */
export function safeExternalUrl (uri: string): string|null {
    let url: URL
    try {
        url = new URL(uri)
    } catch {
        return null
    }
    // `file:////server/share` has no host but is a UNC path to ShellExecute all the same
    const isLocalFile = url.protocol === 'file:' && !url.host && !/^[\\/]{2}/.test(decodeURIComponent(url.pathname))
    if (!['http:', 'https:'].includes(url.protocol) && !isLocalFile) {
        return null
    }
    return url.href
}

export type LinkModifier = 'ctrlKey'|'altKey'|'shiftKey'|'metaKey'|null

/** `clickableLinks.modifier`: the key that must be held for a click to open a link */
export function modifierHeld (event: MouseEvent, modifier: LinkModifier|undefined): boolean {
    return !modifier || !!event[modifier]
}
