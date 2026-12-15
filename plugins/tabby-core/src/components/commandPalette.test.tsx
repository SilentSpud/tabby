import { afterEach, describe, expect, it } from 'vitest'
import { flush } from 'solid-js'
import { ModalHost, ModalService } from '../ui/modal'
import { Mounted, mount, settle } from '../ui/test-utils'
import type { CommandPaletteItem } from '../commandPalette/model'
import { COMMAND_PALETTE_RESULT_LIMIT, CommandPalette, CommandPaletteProps, CommandPaletteResult } from './commandPalette.component.tsx'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

const item = (id: string, kind: CommandPaletteItem['kind'], label: string, extra: Partial<CommandPaletteItem> = {}): CommandPaletteItem =>
    ({ id, kind, label, run: () => null, ...extra })

const ITEMS: CommandPaletteItem[] = [
    ...Array.from({ length: 15 }, (_, i) => item(`command:${i}`, 'command', `Command ${i}`)),
    item('command:split', 'command', 'Split right', { hotkey: ['Ctrl-Shift-D'], category: 'Terminal', icon: '<svg class="split-icon"></svg>' }),
    item('profile:p', 'profile', 'Prod server', { providerId: 'ssh', category: 'Work' }),
    item('tab:0', 'tab', 'bash'),
    item('quick-connect:ssh', 'quick-connect', 'Connect to "%s"...', { providerId: 'ssh', category: 'SSH' }),
]

async function open (props: Partial<CommandPaletteProps> = {}) {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    mounted = mount(() => <ModalHost />)
    const modal = mounted.injector.get(ModalService).open<CommandPaletteProps, CommandPaletteResult>(CommandPalette, { items: ITEMS, providerIds: ['ssh'], ...props })
    await settle(20)
    const input = document.querySelector<HTMLInputElement>('.command-palette [data-slot=command-input]')!
    const key = (k: string, init: KeyboardEventInit = {}) => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
        flush()
    }
    const type = async (value: string) => {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await settle()
    }
    return { modal, input, key, type, trigger }
}

const options = () => [...document.querySelectorAll<HTMLElement>('.command-palette .command-palette-item')]
const highlightedLabel = () => document.querySelector('.command-palette .command-palette-item[data-highlighted] .command-palette-label')?.textContent

describe('CommandPalette', () => {
    it('is a combobox over a listbox, focused on open', async () => {
        const { input } = await open()
        expect(document.activeElement).toBe(input)
        expect(input.getAttribute('aria-label')).toBe('Command palette')
        expect(input.getAttribute('aria-autocomplete')).toBe('list')
        const list = document.getElementById(input.getAttribute('aria-controls')!)!
        expect(list.getAttribute('role')).toBe('listbox')
        expect(options().every(x => x.getAttribute('role') === 'option')).toBe(true)
        expect(input.getAttribute('aria-activedescendant')).toBe(options()[0].id)
    })

    it('groups items by kind, with icons, categories and hotkeys', async () => {
        await open({ recentIds: ['tab:0'] })
        expect([...document.querySelectorAll('.command-palette-group')].map(x => x.textContent)).toEqual(['Recently used', 'Commands', 'Profiles'])
        const split = options().find(x => x.textContent!.includes('Split right'))!
        expect(split.querySelector('profile-icon svg.split-icon')).not.toBeNull()
        expect(split.querySelector('.command-palette-category')!.textContent).toBe('Terminal')
        expect([...split.querySelectorAll('.command-palette-hotkey kbd kbd')].map(x => x.textContent)).toEqual(['Ctrl', 'Shift', 'D'])
        // Kinds other than commands are labeled as such without a category
        expect(options()[0].querySelector('.command-palette-category')!.textContent).toBe('Tab')
    })

    it('moves with the arrows, paging keys, Home and End', async () => {
        const { key } = await open()
        expect(highlightedLabel()).toBe('Command 0')
        key('ArrowDown')
        expect(highlightedLabel()).toBe('Command 1')
        key('ArrowUp')
        key('ArrowUp')
        expect(highlightedLabel()).toBe('bash')
        key('Home')
        expect(highlightedLabel()).toBe('Command 0')
        key('PageDown')
        expect(highlightedLabel()).toBe('Command 10')
        key('PageDown')
        expect(highlightedLabel()).toBe('bash')
        key('PageUp')
        expect(highlightedLabel()).toBe('Command 7')
        key('End')
        expect(highlightedLabel()).toBe('bash')
        // Shift+Home is left to the field, for selecting text
        key('Home', { shiftKey: true })
        expect(highlightedLabel()).toBe('bash')
    })

    it('filters fuzzily, highlights the matched letters and picks with Enter', async () => {
        const { modal, key, type } = await open()
        await type('sr')
        expect(options().map(x => x.querySelector('.command-palette-label')!.textContent)).toEqual(['Split right', 'Prod server', 'Connect to "sr"...'])
        expect([...options()[0].querySelectorAll('mark')].map(x => x.textContent)).toEqual(['S', 'r'])
        key('ArrowDown')
        key('Enter')
        const result = await modal.result
        expect(result.item.id).toBe('profile:p')
        expect(result.query).toBe('sr')
    })

    it('narrows with prefixes and hands the query to quick connect', async () => {
        const { modal, key, type } = await open()
        await type('#')
        expect(options().map(x => x.textContent)).toEqual(['bashTab'])
        await type('ssh root@host')
        expect(highlightedLabel()).toBe('Connect to "root@host"...')
        key('Enter')
        await expect(modal.result).resolves.toMatchObject({ item: { id: 'quick-connect:ssh' }, query: 'root@host' })
    })

    it('runs a clicked item', async () => {
        const { modal } = await open()
        options().find(x => x.textContent!.includes('Prod server'))!.click()
        await expect(modal.result).resolves.toMatchObject({ item: { id: 'profile:p' } })
    })

    it('keeps two items sharing an id apart', async () => {
        const twins = [item('command:same', 'command', 'First twin'), item('command:same', 'command', 'Second twin')]
        const { modal, key } = await open({ items: twins })
        expect(new Set(options().map(x => x.id)).size).toBe(2)
        key('ArrowDown')
        expect(highlightedLabel()).toBe('Second twin')
        expect(document.querySelectorAll('.command-palette-item[data-highlighted]')).toHaveLength(1)
        options()[0].dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
        flush()
        expect(highlightedLabel()).toBe('First twin')
        key('Enter')
        await expect(modal.result).resolves.toMatchObject({ item: { label: 'First twin' } })
    })

    it('says when nothing matches', async () => {
        const { type } = await open()
        await type('>zzzz')
        expect(options()).toEqual([])
        expect(document.querySelector('.command-palette')!.textContent).toContain('Nothing matches')
    })

    it('closes on Escape and gives focus back', async () => {
        const { modal, key, trigger } = await open()
        key('Escape')
        await expect(modal.result).rejects.toBeUndefined()
        await settle(10)
        expect(document.activeElement).toBe(trigger)
    })

    it('keeps the rows of items that still match while typing', async () => {
        const { key, type } = await open()
        await type('com')
        const row = (label: string) => options().find(x => x.querySelector('.command-palette-label')!.textContent === label)!
        const before = row('Command 12')
        expect(before).toBeDefined()
        await type('comm')
        expect(row('Command 12')).toBe(before)
        await type('command 1')
        expect(row('Command 12')).toBe(before)
        expect([...before.querySelectorAll('mark')].map(x => x.textContent).join('')).toBe('Command1')
        // the highlight and Enter follow the new order
        key('End')
        const labels = options().map(x => x.querySelector('.command-palette-label')!.textContent)
        expect(highlightedLabel()).toBe(labels.at(-1))
    })

    it('renders at most the result limit while searching, and counts the rest', async () => {
        const many = Array.from({ length: 250 }, (_, i) => item(`profile:${i}`, 'profile', `Server ${i}`))
        const { key, type } = await open({ items: many })
        expect(options()).toHaveLength(250)
        await type('server')
        expect(options()).toHaveLength(COMMAND_PALETTE_RESULT_LIMIT)
        expect(document.querySelector('.command-palette-more')!.textContent).toBe('150 more matches; type more to narrow them down')
        key('End')
        expect(highlightedLabel()).toBe(options().at(-1)!.querySelector('.command-palette-label')!.textContent)
        await type('server 24')
        expect(options().length).toBeLessThan(COMMAND_PALETTE_RESULT_LIMIT)
        expect(document.querySelector('.command-palette-more')).toBeNull()
    })
})
