import { _ } from 'tabby-core'

/** Why `url` can't be connected to, as an untranslated message, or null if it can */
export function validateWebSocketUrl (url: string): string|null {
    const value = url.trim()
    if (!value) {
        return _('Enter a ws:// or wss:// URL')
    }
    let parsed: URL
    try {
        parsed = new URL(value)
    } catch {
        return _('This is not a valid URL')
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
        return _('The URL must start with ws:// or wss://')
    }
    if (!parsed.hostname) {
        return _('The URL has no host')
    }
    if (parsed.hash) {
        return _('A WebSocket URL can\'t have a #fragment')
    }
    return null
}

export function isWebSocketUrl (query: string): boolean {
    return /^wss?:\/\//i.test(query.trim())
}

/** `url` with its user info and query removed, for messages, titles and the credential key */
export function describeWebSocketUrl (url: string): string {
    try {
        const parsed = new URL(url.trim())
        return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
    } catch {
        return url
    }
}

export function withQueryParam (url: string, name: string, value: string): string {
    const parsed = new URL(url.trim())
    parsed.searchParams.set(name, value)
    return parsed.toString()
}
