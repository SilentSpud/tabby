/** What a quick connect profile was given to connect to: `host`, `user@host`, `host:port`, `[v6]:port` */
export interface QuickConnectTarget {
    host: string
    user?: string
    port?: number
}

/** The parsed target, or why the input was refused. */
export type QuickConnectTargetResult = { target: QuickConnectTarget } | { error: QuickConnectTargetError }

/** The part of a quick connect input that was refused. */
export type QuickConnectTargetError = 'empty' | 'whitespace' | 'host' | 'port' | 'user'

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]{0,62}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,62}[a-z0-9_])?)*\.?$/i
const IPV6 = /^[0-9a-f:.]+(%[\w.-]+)?$/i

function isIPv6 (s: string): boolean {
    return s.includes(':') && IPV6.test(s) && (s.match(/::/g)?.length ?? 0) <= 1
}

/**
 * Parses what the user typed for a quick connect profile. Strict on purpose: the input is often
 * pasted, and a stray command or sentence must be refused rather than read as a hostname.
 */
export function parseQuickConnectTarget (input: string): QuickConnectTargetResult {
    const s = input.trim()
    if (!s) {
        return { error: 'empty' }
    }
    if (/\s/.test(s)) {
        return { error: 'whitespace' }
    }

    let rest = s
    let user: string|undefined
    const at = rest.lastIndexOf('@')
    if (at !== -1) {
        user = rest.slice(0, at)
        rest = rest.slice(at + 1)
        // eslint-disable-next-line no-control-regex
        if (!user || /[\x00-\x1f\x7f:/]/.test(user)) {
            return { error: 'user' }
        }
    }

    let host = rest
    let portText: string|undefined
    if (rest.startsWith('[')) {
        const m = /^\[([^\]]+)\](?::(.*))?$/.exec(rest)
        if (!m || !isIPv6(m[1])) {
            return { error: 'host' }
        }
        host = m[1]
        portText = m[2]
    } else if (isIPv6(rest) && rest.split(':').length > 2) {
        // Bare IPv6 without a port
        host = rest
    } else if (rest.includes(':')) {
        const i = rest.lastIndexOf(':')
        host = rest.slice(0, i)
        portText = rest.slice(i + 1)
    }

    if (!isIPv6(host) && !HOSTNAME.test(host)) {
        return { error: 'host' }
    }
    // All digits and dots: has to be a whole IPv4 address, not a mistyped one
    if (/^[\d.]+$/.test(host) && !(/^(\d{1,3}\.){3}\d{1,3}$/.test(host) && host.split('.').every(x => parseInt(x, 10) <= 255))) {
        return { error: 'host' }
    }

    let port: number|undefined
    if (portText !== undefined) {
        port = /^\d{1,5}$/.test(portText) ? parseInt(portText, 10) : NaN
        if (!(port >= 1 && port <= 65535)) {
            return { error: 'port' }
        }
    }

    return { target: { host, user, port } }
}
