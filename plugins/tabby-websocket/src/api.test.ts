import { describe, expect, it } from 'vitest'
import { buildConnection, parseHeaders, usesCredential, type WebSocketProfileOptions } from './api'
import { describeWebSocketUrl, isWebSocketUrl, validateWebSocketUrl, withQueryParam } from './url'

const options = (o: Partial<WebSocketProfileOptions>) => ({ url: 'wss://h/t', mode: 'raw', pingInterval: 30, ...o }) as WebSocketProfileOptions

describe('URL validation', () => {
    it('accepts ws and wss URLs', () => {
        expect(validateWebSocketUrl('ws://localhost:7681/ws')).toBeNull()
        expect(validateWebSocketUrl(' wss://example.com/a?b=c ')).toBeNull()
    })

    it('rejects everything else', () => {
        expect(validateWebSocketUrl('')).toMatch(/Enter/)
        expect(validateWebSocketUrl('not a url')).toMatch(/not a valid/)
        expect(validateWebSocketUrl('https://example.com')).toMatch(/must start/)
        expect(validateWebSocketUrl('ws://h/#x')).toMatch(/fragment/)
    })

    it('strips credentials and the query for display', () => {
        expect(describeWebSocketUrl('wss://u:p@h:1/x?token=s')).toBe('wss://h:1/x')
        expect(describeWebSocketUrl('ws://h/')).toBe('ws://h')
        expect(isWebSocketUrl('WSS://h')).toBe(true)
        expect(isWebSocketUrl('ssh://h')).toBe(false)
        expect(withQueryParam('ws://h/x?a=1', 'token', 'a b')).toBe('ws://h/x?a=1&token=a+b')
    })
})

describe('buildConnection', () => {
    it('puts a raw credential where the profile says', () => {
        expect(buildConnection(options({ auth: 'query', authParam: 'key' }), 's', false).connect.url).toBe('wss://h/t?key=s')
        expect(buildConnection(options({ auth: 'subprotocol', subprotocol: 'a, b' }), 's', false).connect.protocols).toEqual(['a', 'b', 's'])
        expect(buildConnection(options({ auth: 'bearer' }), 's', true).connect.headers).toEqual([['Authorization', 'Bearer s']])
        expect(buildConnection(options({ auth: 'basic' }), 'u:p', true).connect.headers).toEqual([['Authorization', `Basic ${btoa('u:p')}`]])
        expect(buildConnection(options({ auth: 'none' }), 's', true).connect.url).toBe('wss://h/t')
    })

    it('never lists a subprotocol that carries the credential as showable', () => {
        expect(buildConnection(options({ auth: 'subprotocol', subprotocol: 'a' }), 's', false).shownProtocols).toEqual(['a'])
        expect(buildConnection(options({ auth: 'subprotocol' }), 's', false).shownProtocols).toEqual([])
        const k8s = buildConnection(options({ mode: 'k8s' }), 't', false)
        expect(k8s.connect.protocols?.some(p => p.startsWith('base64url.bearer'))).toBe(true)
        expect(k8s.shownProtocols.some(p => p.startsWith('base64url.bearer'))).toBe(false)
    })

    it('refuses what the page transport can\'t send', () => {
        expect(() => buildConnection(options({ auth: 'bearer' }), 's', false)).toThrow(/desktop/)
        expect(() => buildConnection(options({ headers: 'X-A: 1' }), null, false)).toThrow(/desktop/)
    })

    it('adds headers, pings and the certificate option natively', () => {
        const { connect } = buildConnection(options({ headers: 'X-A: 1\n\nOrigin: https://o', acceptInvalidCertificates: true }), null, true)
        expect(connect.headers).toEqual([['X-A', '1'], ['Origin', 'https://o']])
        expect(connect.pingIntervalMs).toBe(30000)
        expect(connect.acceptInvalidCertificates).toBe(true)
    })

    it('sends a ttyd credential as Basic auth too, where it can', () => {
        expect(buildConnection(options({ mode: 'ttyd' }), 'u:p', true).connect.headers).toEqual([['Authorization', `Basic ${btoa('u:p')}`]])
        expect(buildConnection(options({ mode: 'ttyd' }), 'u:p', false).connect.headers).toEqual([])
        expect(buildConnection(options({ mode: 'ttyd' }), null, true).connect.protocols).toEqual(['tty'])
    })

    it('rejects malformed headers', () => {
        expect(() => parseHeaders('no colon')).toThrow()
        expect(usesCredential({ mode: 'raw', auth: 'none' })).toBe(false)
        expect(usesCredential({ mode: 'k8s', auth: 'none' })).toBe(true)
    })
})
