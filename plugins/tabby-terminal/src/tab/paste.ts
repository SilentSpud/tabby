import { bracketPaste, normalizePasteLineEndings } from '../helpers'

export interface PasteOptions {
    replaceNewlinesWithSpaces: boolean
    trimWhitespace: boolean
    warnOnMultiline: boolean
}

export interface PreparedPaste {
    data: string
    multiline: boolean
    /** Multiline and the user asked to be warned: the per-target trimming is skipped */
    warnMultiline: boolean
}

/** The clipboard text as every target gets it, before per-target trimming and bracketing */
export function preparePaste (raw: string, opts: PasteOptions): PreparedPaste {
    let data = normalizePasteLineEndings(raw)
    if (opts.replaceNewlinesWithSpaces) {
        data = data.replace(/[\r\n]+/g, ' ')
    }
    if (opts.trimWhitespace && data.indexOf('\r') === data.length - 1) {
        // Ends with a newline and has no other line breaks
        data = data.substring(0, data.length - 1)
    }
    const multiline = data.includes('\r') || data.includes('\n')
    return { data, multiline, warnMultiline: multiline && opts.warnOnMultiline }
}

export interface PasteTargetOptions {
    alternateScreen: boolean
    trimWhitespace: boolean
    warnMultiline: boolean
    bracketed: boolean
}

/** The text sent to one target tab */
export function pasteForTarget (data: string, opts: PasteTargetOptions): string {
    if (!opts.alternateScreen && !opts.warnMultiline && opts.trimWhitespace) {
        data = data.trimEnd()
        if (!data.includes('\r')) {
            data = data.trimStart()
        }
    }
    return opts.bracketed ? bracketPaste(data) : data
}
