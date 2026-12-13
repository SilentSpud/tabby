import * as shellQuote from 'shell-quote'

/**
 * Hostnames that may be put into a proxy command: letters, digits, `.` `_` `-`, and `:` `%` for
 * IPv6 addresses and zone IDs (stored without brackets). Stricter than OpenSSH's
 * valid_hostname(), which only refuses shell metacharacters, quotes, whitespace and control
 * characters.
 */
const VALID_HOST = /^[\p{L}\p{N}._:%-]+$/u

/**
 * Characters OpenSSH's valid_ruser() refuses in a user name, plus `$`, `*` and `?` (variable
 * and glob expansion if the command is a shell script).
 */
// eslint-disable-next-line no-control-regex
const INVALID_USER_CHAR = /['`"$;&<>|(){}*?\s\u0000-\u001f\u007f]/u

function assertValidHost (host: string): void {
    if (!VALID_HOST.test(host) || host.startsWith('-')) {
        throw new Error('Proxy command uses %h but the host name contains characters that are not allowed there')
    }
}

function assertValidUser (user: string): void {
    if (user.startsWith('-') || INVALID_USER_CHAR.test(user) || user.endsWith('\\')) {
        throw new Error('Proxy command uses %r but the user name contains characters that are not allowed there')
    }
}

/**
 * Splits a proxy command into argv and expands OpenSSH's `%h` (host), `%p` (port), `%r` (remote
 * user) and `%%` (a literal `%`). Other `%` sequences are left as they are.
 *
 * Expansion happens after splitting, so a value is always exactly one argument (or part of one)
 * and never changes argument boundaries. The command can still pass that argument to a shell
 * (`sh -c "nc %h %p"`), so, like OpenSSH, host and user names with shell metacharacters,
 * quotes, whitespace or a leading `-` are refused instead of expanded.
 */
export function parseProxyCommand (command: string, host: string|null|undefined, port: number|string|null|undefined, user?: string|null): string[] {
    // parse() yields operator objects for things like && or |, which newCommand
    // can't run - it spawns a single process, not a shell. Dropping them silently
    // would turn "a && b" into "a b", so refuse instead.
    const argv = shellQuote.parse(command)
    if (!argv.every((x): x is string => typeof x === 'string')) {
        throw new Error('Proxy command contains shell operators, which are not supported')
    }
    if (!argv.length || !argv[0]) {
        throw new Error('Proxy command is empty')
    }

    const expand = (token: string): string => {
        switch (token) {
            case '%%':
                return '%'
            case '%h': {
                const h = (host ?? '').trim()
                if (!h) {
                    throw new Error('Proxy command uses %h but the profile has no host')
                }
                assertValidHost(h)
                return h
            }
            case '%p': {
                const p = String(port ?? 22).trim() || '22'
                if (!/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535) {
                    throw new Error('Proxy command uses %p but the port is not valid')
                }
                return String(Number(p))
            }
            case '%r': {
                const r = user ?? ''
                assertValidUser(r)
                return r
            }
        }
        return token
    }
    // One left-to-right pass: `%%h` is a literal `%h`, and expanded values are never re-expanded
    return argv.map(arg => arg.replace(/%[%hpr]/g, expand))
}
