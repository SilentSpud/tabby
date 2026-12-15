import { describe, expect, it, vi } from 'vitest'
import { buildLinkRegex, dispatchLink, modifierHeld, safeExternalUrl, type LinkHandlerLike } from './links'

function handler (regex: RegExp, options: Partial<LinkHandlerLike> = {}): LinkHandlerLike & { handled: string[] } {
    const handled: string[] = []
    return {
        regex,
        fullMatchRegex: new RegExp(`^${regex.source}$`),
        convert: uri => uri,
        verify: () => true,
        handle: uri => handled.push(uri),
        handled,
        ...options,
    }
}

describe('linkifier', () => {
    it('combines handler patterns and rejects invalid ones', () => {
        const regex = buildLinkRegex([{ regex: /a+/ }, { regex: /b\d/ }])!
        expect('xx b7'.match(regex)?.[0]).toBe('b7')
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        expect(buildLinkRegex([{ regex: /a/ }, { regex: { source: '(' } as RegExp }])).toBeNull()
    })

    it('uses the first handler that fully matches, converts and verifies', async () => {
        const rejecting = handler(/\/\w+/, { verify: () => false })
        const converting = handler(/\/\w+/, { convert: uri => `/home${uri}` })
        const other = handler(/\d+/)
        expect(await dispatchLink([other, rejecting, converting], '/etc')).toBe(true)
        expect(rejecting.handled).toEqual([])
        expect(converting.handled).toEqual(['/home/etc'])
        expect(await dispatchLink([other], '/etc')).toBe(false)
    })

    it('opens only http(s) and local file URLs from OSC 8 links', () => {
        expect(safeExternalUrl('https://example.org/x')).toBe('https://example.org/x')
        expect(safeExternalUrl('file:///etc/hosts')).toBe('file:///etc/hosts')
        expect(safeExternalUrl('file://server/share/x')).toBeNull()
        expect(safeExternalUrl('file:////server/share/x.exe')).toBeNull()
        expect(safeExternalUrl('file:///%5C%5Cserver/share')).toBeNull()
        expect(safeExternalUrl('javascript:alert(1)')).toBeNull()
        expect(safeExternalUrl('not a url')).toBeNull()
    })

    it('honours the click modifier', () => {
        expect(modifierHeld(new MouseEvent('click'), null)).toBe(true)
        expect(modifierHeld(new MouseEvent('click'), 'ctrlKey')).toBe(false)
        expect(modifierHeld(new MouseEvent('click', { ctrlKey: true }), 'ctrlKey')).toBe(true)
    })
})

describe('network paths', () => {
    it('are recognised in either slash style, quoted or not', async () => {
        const { isNetworkPath } = await import('./handlers')
        expect(isNetworkPath('\\\\attacker\\share\\x')).toBe(true)
        expect(isNetworkPath('//attacker/share')).toBe(true)
        expect(isNetworkPath('"\\\\attacker\\share x"')).toBe(true)
        expect(isNetworkPath('C:\\Users\\x')).toBe(false)
        expect(isNetworkPath('/etc/hosts')).toBe(false)
    })
})
