import { describe, expect, it, vi } from 'vitest'
import { ClipboardWriteAnswer, ClipboardWriteGate, ClipboardWriteMode, clipboardPreview } from './clipboardWrite'

function gate (mode: ClipboardWriteMode|undefined, answer: ClipboardWriteAnswer = { allow: true, rememberHost: false }, allowedHosts: string[] = []) {
    const hosts = [...allowedHosts]
    const ask = vi.fn(async () => answer)
    const rememberHost = vi.fn((host: string) => { hosts.push(host) })
    const self = new ClipboardWriteGate({ mode: () => mode, allowedHosts: () => hosts, rememberHost, ask })
    return { self, ask, rememberHost, hosts }
}

describe('OSC 52 clipboard writes', () => {
    it('allows or denies without asking when set to', async () => {
        const allow = gate('allow')
        expect(await allow.self.request('x', 'example.org')).toBe(true)
        const deny = gate('deny')
        expect(await deny.self.request('x', 'example.org')).toBe(false)
        expect(allow.ask).not.toHaveBeenCalled()
        expect(deny.ask).not.toHaveBeenCalled()
    })

    it('asks by default, once per session', async () => {
        const { self, ask } = gate(undefined)
        expect(await self.request('one', null)).toBe(true)
        expect(await self.request('two', null)).toBe(true)
        expect(ask).toHaveBeenCalledOnce()
        expect(ask).toHaveBeenCalledWith('one', null)

        self.reset()
        expect(await self.request('three', null)).toBe(true)
        expect(ask).toHaveBeenCalledTimes(2)
    })

    it('keeps a refusal for the rest of the session', async () => {
        const { self, ask } = gate('ask', { allow: false, rememberHost: false })
        expect(await self.request('one', null)).toBe(false)
        expect(await self.request('two', null)).toBe(false)
        expect(ask).toHaveBeenCalledOnce()
    })

    it('drops writes that arrive while the prompt is open', async () => {
        let answer!: (value: ClipboardWriteAnswer) => void
        const ask = vi.fn(() => new Promise<ClipboardWriteAnswer>(resolve => { answer = resolve }))
        const self = new ClipboardWriteGate({ mode: () => 'ask', allowedHosts: () => [], rememberHost: vi.fn(), ask })
        const first = self.request('shown', null)
        expect(await self.request('sneaky', null)).toBe(false)
        answer({ allow: true, rememberHost: false })
        expect(await first).toBe(true)
        expect(ask).toHaveBeenCalledOnce()
    })

    it('treats a failed prompt as a refusal', async () => {
        const self = new ClipboardWriteGate({ mode: () => 'ask', allowedHosts: () => [], rememberHost: vi.fn(), ask: async () => { throw new Error('closed') } })
        expect(await self.request('x', null)).toBe(false)
    })

    it('remembers a host the user always allows', async () => {
        const { self, ask, rememberHost, hosts } = gate('ask', { allow: true, rememberHost: true })
        expect(await self.request('x', 'example.org')).toBe(true)
        expect(rememberHost).toHaveBeenCalledWith('example.org')
        expect(hosts).toEqual(['example.org'])

        self.reset()
        expect(await self.request('y', 'example.org')).toBe(true)
        expect(ask).toHaveBeenCalledOnce()
    })

    it('does not remember a host on refusal or without a host', async () => {
        const refused = gate('ask', { allow: false, rememberHost: true })
        await refused.self.request('x', 'example.org')
        expect(refused.rememberHost).not.toHaveBeenCalled()

        const local = gate('ask', { allow: true, rememberHost: true })
        await local.self.request('x', null)
        expect(local.rememberHost).not.toHaveBeenCalled()
    })

    it('does not ask about an allowed host, but does about others', async () => {
        const { self, ask } = gate('ask', { allow: false, rememberHost: false }, ['trusted.example'])
        expect(await self.request('x', 'trusted.example')).toBe(true)
        expect(ask).not.toHaveBeenCalled()
        expect(await self.request('x', 'other.example')).toBe(false)
        expect(ask).toHaveBeenCalledOnce()
    })

    it('allowed hosts do not override "deny"', async () => {
        const { self } = gate('deny', undefined, ['trusted.example'])
        expect(await self.request('x', 'trusted.example')).toBe(false)
    })
})

describe('clipboard preview', () => {
    it('keeps plain text, line feeds and tabs', () => {
        expect(clipboardPreview('echo hi\n\tdone')).toBe('echo hi\n\tdone')
        expect(clipboardPreview('a\r\nb')).toBe('a\nb')
    })

    it('escapes control characters', () => {
        expect(clipboardPreview('safe\rrm -rf ~\x1b[2K')).toBe('safe\\015rm -rf ~\\033[2K')
        expect(clipboardPreview('\x00\x7f\x9b')).toBe('\\000\\177\\233')
    })

    it('cuts off long text', () => {
        const long = clipboardPreview('x'.repeat(1000))
        expect(long).toBe('x'.repeat(400) + '…')
        const tall = clipboardPreview(Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'))
        expect(tall.split('\n')).toHaveLength(8)
        expect(tall.endsWith('line 7…')).toBe(true)
    })

    it('does not split a surrogate pair', () => {
        const preview = clipboardPreview('x'.repeat(399) + '😀'.repeat(10))
        expect(preview).toBe('x'.repeat(399) + '…')
    })
})
