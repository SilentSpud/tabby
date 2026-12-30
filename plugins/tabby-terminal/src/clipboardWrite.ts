/**
 * What happens when a program in the terminal sets the clipboard through OSC 52
 * (`terminal.clipboardWrite`). Reading the clipboard (`OSC 52 ; c ; ?`) is never allowed.
 */
export type ClipboardWriteMode = 'allow'|'ask'|'deny'

/** Longest preview shown in the prompt, in characters */
const PREVIEW_MAX_LENGTH = 400
/** Most lines shown in the prompt's preview */
const PREVIEW_MAX_LINES = 8

/**
 * Text to show the user before a program sets the clipboard: line feeds and tabs are kept, other
 * control characters (an escape sequence pasted into a shell, a carriage return that hides what
 * came before it) are shown as octal escapes (`ESC` → `\033`), and long text is cut off.
 */
export function clipboardPreview (text: string): string {
    // eslint-disable-next-line no-control-regex -- matches control characters on purpose
    let preview = text.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0'))
    let truncated = false
    const lines = preview.split('\n')
    if (lines.length > PREVIEW_MAX_LINES) {
        preview = lines.slice(0, PREVIEW_MAX_LINES).join('\n')
        truncated = true
    }
    if (preview.length > PREVIEW_MAX_LENGTH) {
        // Don't cut a surrogate pair in half
        let end = PREVIEW_MAX_LENGTH
        if (/[\ud800-\udbff]/.test(preview[end - 1])) {
            end--
        }
        preview = preview.slice(0, end)
        truncated = true
    }
    return truncated ? preview + '…' : preview
}

/** Answer to a clipboard write prompt */
export interface ClipboardWriteAnswer {
    allow: boolean
    /** Allow this host from now on (only offered when there is a host) */
    rememberHost: boolean
}

export interface ClipboardWriteGateOptions {
    /** `terminal.clipboardWrite` */
    mode: () => ClipboardWriteMode|undefined
    /** `terminal.clipboardWriteAllowedHosts` */
    allowedHosts: () => string[]
    /** Adds a host to `terminal.clipboardWriteAllowedHosts` and saves the config */
    rememberHost: (host: string) => void
    /** Shows the prompt */
    ask: (text: string, host: string|null) => Promise<ClipboardWriteAnswer>
}

/**
 * Decides on OSC 52 clipboard writes for one terminal. With `ask`, the first write of a session
 * prompts and the answer holds for the rest of that session ({@link reset} starts a new one); a host
 * the user allowed for good is not asked about. Writes that arrive while the prompt is open are
 * dropped: the user is answering about the text they can see.
 */
export class ClipboardWriteGate {
    private sessionDecision: boolean|null = null
    private prompting = false

    constructor (private options: ClipboardWriteGateOptions) { }

    /** Forgets this session's answer */
    reset (): void {
        this.sessionDecision = null
    }

    /**
     * Resolves true if `text` may be put on the clipboard
     * @param host - The remote host the program runs on, for remembering it (SSH tabs), or null
     */
    async request (text: string, host: string|null): Promise<boolean> {
        const mode = this.options.mode() ?? 'ask'
        if (mode === 'allow') {
            return true
        }
        if (mode !== 'ask') {
            return false
        }
        if (host && this.options.allowedHosts().includes(host)) {
            return true
        }
        if (this.sessionDecision !== null) {
            return this.sessionDecision
        }
        if (this.prompting) {
            return false
        }
        this.prompting = true
        let answer: ClipboardWriteAnswer
        try {
            answer = await this.options.ask(text, host)
        } catch {
            answer = { allow: false, rememberHost: false }
        } finally {
            this.prompting = false
        }
        this.sessionDecision = answer.allow
        if (answer.allow && answer.rememberHost && host) {
            this.options.rememberHost(host)
        }
        return answer.allow
    }
}
