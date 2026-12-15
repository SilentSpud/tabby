import { afterEach, describe, expect, it, vi } from 'vitest'
import { For, createSignal, flush } from 'solid-js'
import { NativeSelect, Select } from './select'
import { Mounted, keydown, mount, settle } from '../test-utils'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

function press (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup=listbox]')!
const listbox = () => document.querySelector<HTMLElement>('[role=listbox]')
const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]

describe('Select', () => {
    it('shows the value, opens a listbox and picks an option by pointer', async () => {
        const [value, setValue] = createSignal<number|null>(null)
        mounted = mount(() => <Select
            aria-label='Mode'
            value={value()}
            onChange={setValue}
            options={[{ value: null, label: 'Off' }, { value: 1, label: 'One' }, { value: 2, label: 'Two', disabled: true }]}
        />)
        await settle()
        expect(trigger()).toHaveTextContent('Off')
        expect(trigger()).toHaveAttribute('aria-expanded', 'false')
        expect(trigger().getAttribute('aria-labelledby')).toContain(trigger().id)

        press(trigger())
        await settle(10)
        expect(listbox()).toBeInTheDocument()
        expect(options().map(x => x.textContent)).toEqual(['Off', 'One', 'Two'])
        expect(options()[0]).toHaveAttribute('aria-selected', 'true')
        expect(options()[2]).toHaveAttribute('aria-disabled', 'true')

        press(options()[1])
        await settle(10)
        expect(value()).toBe(1)
        expect(listbox()).toBeNull()
        expect(trigger()).toHaveTextContent('One')
    })

    it('works from the keyboard', async () => {
        const onChange = vi.fn()
        mounted = mount(() => <Select
            aria-label='Fruit'
            value='a'
            onChange={onChange}
            options={[{ value: 'a', label: 'Apple' }, { value: 'b', label: 'Banana' }, { value: 'c', label: 'Cherry' }]}
        />)
        await settle()
        trigger().focus()
        keydown(trigger(), 'ArrowDown')
        await settle(10)
        expect(listbox()).toBeInTheDocument()
        const active = () => document.activeElement!
        keydown(active(), 'ArrowDown')
        await settle()
        keydown(active(), 'Enter')
        await settle(10)
        expect(onChange).toHaveBeenCalledWith('b')
        expect(listbox()).toBeNull()

        trigger().focus()
        keydown(trigger(), 'Enter')
        await settle(10)
        expect(listbox()).toBeInTheDocument()
        keydown(active(), 'Escape')
        await settle(10)
        expect(listbox()).toBeNull()
        expect(onChange).toHaveBeenCalledTimes(1)
    })

    it('takes its accessible name from a settings row title', async () => {
        mounted = mount(() => <div class='form-line'>
            <div class='header'><div class='title'>Language</div></div>
            <Select value={1} onChange={() => null} options={[{ value: 1, label: 'English' }]} />
        </div>)
        await settle()
        const title = document.querySelector('.title')!
        expect(title.id).not.toBe('')
        expect(trigger().getAttribute('aria-labelledby')).toContain(title.id)
    })
})

describe('NativeSelect', () => {
    it('keeps the <select> API: option children, selected, and change events on the select', async () => {
        const langs = [{ code: 'de', name: 'Deutsch' }, { code: 'fr', name: 'Français' }]
        const [lang, setLang] = createSignal<string|null>('fr')
        const seen: [number, string][] = []
        mounted = mount(() => <NativeSelect data-testid='lang' class='custom' onChange={e => {
            const index = e.currentTarget.selectedIndex
            seen.push([index, e.currentTarget.value])
            setLang(index === 0 ? null : langs[index - 1].code)
        }}>
            <option selected={!lang()}>Automatic</option>
            <For each={langs}>{l => <option value={l.code} selected={lang() === l.code}>{l.name}</option>}</For>
        </NativeSelect>)
        await settle()
        expect(trigger()).toHaveClass('custom')
        expect(trigger()).toHaveTextContent('Français')
        expect(document.querySelector('[data-testid=lang]')).toBeInstanceOf(HTMLSelectElement)

        press(trigger())
        await settle(10)
        expect(options().map(x => x.textContent)).toEqual(['Automatic', 'Deutsch', 'Français'])
        press(options()[0])
        await settle(10)
        expect(seen).toEqual([[0, 'Automatic']])
        expect(lang()).toBeNull()
        expect(trigger()).toHaveTextContent('Automatic')

        // the selection follows state changed elsewhere
        setLang('de')
        flush()
        await settle()
        expect(trigger()).toHaveTextContent('Deutsch')
    })
})
