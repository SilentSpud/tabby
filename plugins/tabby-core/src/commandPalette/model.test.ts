import { describe, expect, it } from 'vitest'
import {
    buildCommandPaletteSections, flattenCommandPaletteSections, navigateCommandPalette, parseCommandPaletteQuery,
    type CommandPaletteItem,
} from './model'

const item = (id: string, kind: CommandPaletteItem['kind'], label: string, extra: Partial<CommandPaletteItem> = {}): CommandPaletteItem =>
    ({ id, kind, label, run: () => null, ...extra })

const ITEMS = [
    item('command:new-tab', 'command', 'New tab'),
    item('command:close-tab', 'command', 'Close tab'),
    item('command:hotkeys', 'command', 'Hotkeys', { category: 'Settings' }),
    item('command:zoom', 'command', 'Zoom in', { keywords: ['bigger font'] }),
    item('profile:a', 'profile', 'Prod server', { providerId: 'ssh', category: 'Work' }),
    item('profile:b', 'profile', 'Router', { providerId: 'telnet' }),
    item('tab:0', 'tab', 'bash'),
    item('quick-connect:ssh', 'quick-connect', 'Connect to "%s"...', { providerId: 'ssh' }),
]

const labels = (query: string, recent: string[] = []) => flattenCommandPaletteSections(
    buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery(query, ['ssh', 'telnet']), recent),
).map(x => x.label)

describe('parseCommandPaletteQuery', () => {
    it('reads the mode prefixes', () => {
        expect(parseCommandPaletteQuery('>split')).toEqual({ mode: 'command', text: 'split' })
        expect(parseCommandPaletteQuery('@ prod')).toEqual({ mode: 'profile', text: 'prod' })
        expect(parseCommandPaletteQuery('#bash')).toEqual({ mode: 'tab', text: 'bash' })
        expect(parseCommandPaletteQuery('  new tab ')).toEqual({ mode: 'all', text: 'new tab' })
    })

    it('reads a quick connect provider prefix', () => {
        expect(parseCommandPaletteQuery('ssh root@host', ['ssh'])).toEqual({ mode: 'profile', text: 'root@host', providerId: 'ssh' })
        expect(parseCommandPaletteQuery('SSH host', ['ssh'])).toMatchObject({ providerId: 'ssh' })
        expect(parseCommandPaletteQuery('ssh host', [])).toEqual({ mode: 'all', text: 'ssh host' })
        expect(parseCommandPaletteQuery('sshhost', ['ssh'])).toEqual({ mode: 'all', text: 'sshhost' })
    })
})

describe('buildCommandPaletteSections', () => {
    it('groups by kind with recently used items on top', () => {
        const sections = buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery(''), ['profile:a', 'command:zoom', 'gone'])
        expect(sections.map(x => [x.id, x.entries.map(e => e.item.id)])).toEqual([
            ['recent', ['profile:a', 'command:zoom']],
            ['command', ['command:new-tab', 'command:close-tab', 'command:hotkeys']],
            ['profile', ['profile:b']],
            ['tab', ['tab:0']],
        ])
    })

    it('ranks matches across kinds and highlights the label', () => {
        const [results] = buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery('tab'))
        expect(results.id).toBe('results')
        expect(results.entries.map(x => x.label)).toEqual(['New tab', 'Close tab', 'Connect to "tab"...'])
        expect(results.entries[0].positions).toEqual([4, 5, 6])
    })

    it('needs every term, and matches categories and keywords without highlighting them', () => {
        expect(labels('close tab')).toEqual(['Close tab'])
        expect(labels('settings hot')).toEqual(['Hotkeys'])
        expect(labels('font')).toEqual(['Zoom in', 'Connect to "font"...'])
        const [results] = buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery('bigger'))
        expect(results.entries[0].positions).toEqual([])
    })

    it('narrows to one kind with a prefix', () => {
        expect(labels('>')).toEqual(['New tab', 'Close tab', 'Hotkeys', 'Zoom in'])
        expect(labels('#')).toEqual(['bash'])
        expect(labels('@r')).toEqual(['Router', 'Prod server', 'Connect to "r"...'])
    })

    it('offers quick connect first after a provider prefix, and only for that provider', () => {
        expect(labels('ssh prod')).toEqual(['Connect to "prod"...', 'Prod server'])
        expect(labels('telnet r')).toEqual(['Router'])
    })

    it('offers quick connect for address-like text only when not asked for', () => {
        expect(labels('root@host')).toEqual(['Connect to "root@host"...'])
        expect(labels('new tab')).toEqual(['New tab'])
    })

    it('ranks recently used matches higher', () => {
        expect(labels('tab', ['command:close-tab'])[0]).toBe('Close tab')
    })

    it('keeps the best matches up to the limit, counts the rest, and still offers quick connect', () => {
        const [results] = buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery('o', ['ssh']), [], 2)
        expect(results.entries.map(x => x.label)).toEqual([
            ...flattenCommandPaletteSections(buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery('o', ['ssh']))).map(x => x.label).slice(0, 2),
            'Connect to "o"...',
        ])
        expect(results.more).toBeGreaterThan(0)
        expect(buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery('', ['ssh']), [], 2).flatMap(x => x.entries)).toHaveLength(ITEMS.length - 1)
        expect(buildCommandPaletteSections(ITEMS, parseCommandPaletteQuery('hotkeys', ['ssh']), [], 2)[0].more).toBeUndefined()
    })
})

describe('navigateCommandPalette', () => {
    it('wraps the arrows and stops paging at the ends', () => {
        expect(navigateCommandPalette('ArrowDown', 0, 3)).toBe(1)
        expect(navigateCommandPalette('ArrowDown', 2, 3)).toBe(0)
        expect(navigateCommandPalette('ArrowUp', 0, 3)).toBe(2)
        expect(navigateCommandPalette('PageDown', 5, 30)).toBe(15)
        expect(navigateCommandPalette('PageDown', 25, 30)).toBe(29)
        expect(navigateCommandPalette('PageUp', 5, 30)).toBe(0)
        expect(navigateCommandPalette('Home', 7, 30)).toBe(0)
        expect(navigateCommandPalette('End', 7, 30)).toBe(29)
    })

    it('ignores other keys and empty lists', () => {
        expect(navigateCommandPalette('a', 0, 3)).toBeNull()
        expect(navigateCommandPalette('ArrowDown', 0, 0)).toBeNull()
    })
})
