/**
 * Makes text the SSH server chose (the pre-auth banner, keyboard-interactive name, instruction
 * and prompts) safe to write to the terminal, the way OpenSSH prints it: printable text, line
 * feeds and tabs are kept; every other C0 control, DEL and C1 control (U+0080-U+009F) becomes a
 * visible octal escape (`ESC` → `\033`). An escape sequence therefore shows as text
 * (`\033[2J`) instead of clearing the screen, retitling the window, setting the clipboard or
 * faking a prompt. CRLF line ends become LF; a lone CR, which could overwrite what was printed
 * before it, is escaped too.
 *
 * The result contains no control characters other than `\n` and `\t`, so applying it twice
 * changes nothing.
 */
export function sanitizeServerText (text: string): string {
    // eslint-disable-next-line no-control-regex -- matches control characters on purpose
    return text.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0'))
}
