import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('tabby-core', () => ({
    loadNerdFontGlyphs: async () => [{ name: 'fa-star', code: 'f005' }],
}))

import { loadIconEntries } from './icons'

const iconify = (prefix: string, names: string[]) => ({
    prefix, width: 24, height: 24,
    icons: Object.fromEntries(names.map(n => [n, { body: `<path d="${n}"/>` }])),
})

function stubFetch () {
    const fetched: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        fetched.push(url)
        const body = url.includes('dashboardIcons')
            ? { proxmox: { aliases: ['pve'], variants: { light: '<svg/>', dark: '<svg/>' } } }
            : url.includes('tabler') ? iconify('tabler', ['star']) : iconify('mdi', ['server', 'apple'])
        return { ok: true, json: async () => body }
    }))
    return fetched
}

afterEach(() => vi.unstubAllGlobals())

describe('loadIconEntries', () => {
    it('leaves the service logos alone until they are chosen, and loads each source once', async () => {
        const fetched = stubFetch()
        const [icons] = await Promise.all([loadIconEntries('icons'), loadIconEntries('icons')])
        expect(icons.map(e => e.name)).toEqual(['mdi:apple', 'mdi:server', 'nf-fa-star', 'tabler:star'])
        expect(fetched).toHaveLength(2)
        expect(fetched.some(u => u.includes('dashboardIcons'))).toBe(false)

        const logos = await loadIconEntries('logos')
        expect(logos).toEqual([expect.objectContaining({ name: 'dashboard:proxmox', searchTerms: ['pve'] })])
        expect(logos[0].variants?.map(v => v.key)).toEqual(['light', 'dark'])
        expect(fetched).toHaveLength(3)
    })
})
