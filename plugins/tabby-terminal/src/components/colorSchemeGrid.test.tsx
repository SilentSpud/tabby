import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal, flush } from 'solid-js'
import { ConfigService, type TerminalColorScheme } from 'tabby-core'
import { Mounted, keydown, mount } from '../../../tabby-core/src/ui/test-utils'
import { ColorSchemeGrid } from './colorSchemeGrid.component.tsx'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

const scheme = (name: string): TerminalColorScheme => ({
    name,
    foreground: '#ffffff',
    background: '#000000',
    cursor: '#ff0000',
    colors: Array.from({ length: 16 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`),
})

const SCHEMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(scheme)
const configStub = { store: { terminal: { font: 'monospace', nerdFontSymbols: false } } }

const cards = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]

function setup (initial = 'C', columns = 3) {
    const [selected, setSelected] = createSignal(initial)
    const [filter, setFilter] = createSignal('')
    const onSelect = vi.fn((s: TerminalColorScheme) => setSelected(s.name))
    mounted = mount(() => <ColorSchemeGrid
        schemes={SCHEMES.filter(x => x.name.toLowerCase().includes(filter().toLowerCase()))}
        isSelected={s => s.name === selected()}
        onSelect={onSelect}
        label='Schemes'
    />, [{ provide: ConfigService, useValue: configStub }])
    // jsdom has no layout: fake an auto-filled grid of `columns` per row
    for (const [i, card] of cards().entries()) {
        Object.defineProperty(card, 'offsetTop', { configurable: true, get: () => Math.floor(i / columns) * 100 })
    }
    return { onSelect, selected, setFilter }
}

describe('ColorSchemeGrid', () => {
    it('renders a card per scheme with the selected one marked', () => {
        setup()
        expect(document.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Schemes')
        expect(cards().map(x => x.textContent)).toEqual(SCHEMES.map(x => expect.stringContaining(x.name)))
        expect(cards().map(x => x.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false', 'false', 'false', 'false'])
        expect(cards()[2].classList.contains('selected')).toBe(true)
        expect(cards()[0].querySelectorAll('.swatches span')).toHaveLength(16)
    })

    it('has a single tab stop on the selected card', () => {
        setup()
        expect(cards().map(x => x.tabIndex)).toEqual([-1, -1, 0, -1, -1, -1, -1])
    })

    it('selects on click', () => {
        const { onSelect, selected } = setup()
        cards()[4].click()
        flush()
        expect(onSelect).toHaveBeenCalledWith(SCHEMES[4])
        expect(selected()).toBe('E')
        expect(cards()[4].getAttribute('aria-selected')).toBe('true')
    })

    it('moves focus with the arrow keys, Home and End', () => {
        setup()
        const at = () => cards().indexOf(document.activeElement as HTMLElement)
        cards()[2].focus()
        keydown(document.activeElement!, 'ArrowRight')
        expect(at()).toBe(3)
        keydown(document.activeElement!, 'ArrowDown')
        expect(at()).toBe(6)
        keydown(document.activeElement!, 'ArrowDown')
        expect(at()).toBe(6)
        keydown(document.activeElement!, 'ArrowUp')
        expect(at()).toBe(3)
        keydown(document.activeElement!, 'ArrowLeft')
        expect(at()).toBe(2)
        keydown(document.activeElement!, 'Home')
        expect(at()).toBe(0)
        keydown(document.activeElement!, 'ArrowLeft')
        expect(at()).toBe(0)
        keydown(document.activeElement!, 'End')
        expect(at()).toBe(6)
        flush()
        expect(cards()[6].tabIndex).toBe(0)
        expect(cards().filter(x => x.tabIndex === 0)).toHaveLength(1)
    })

    it('takes Down into a short last row', () => {
        setup()
        cards()[5].focus()
        keydown(document.activeElement!, 'ArrowDown')
        expect(document.activeElement).toBe(cards()[6])
    })

    it('selects the focused card with Enter and Space', () => {
        const { onSelect, selected } = setup()
        cards()[0].focus()
        keydown(document.activeElement!, 'Enter')
        flush()
        expect(onSelect).toHaveBeenLastCalledWith(SCHEMES[0])
        expect(selected()).toBe('A')
        keydown(document.activeElement!, 'ArrowRight')
        keydown(document.activeElement!, ' ')
        flush()
        expect(selected()).toBe('B')
    })

    it('follows the filter', () => {
        const { setFilter } = setup()
        setFilter('e')
        flush()
        expect(cards().map(x => x.title)).toEqual(['E'])
        // the selected scheme is filtered out: the first card takes the tab stop
        expect(cards()[0].tabIndex).toBe(0)
    })
})
