import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal, flush } from 'solid-js'
import { Accordion } from './accordion'
import { Dropdown } from './dropdown'
import { Checkbox, ColorPicker, Toggle } from './forms'
import { Nav } from './nav'
import { tooltip } from './tooltip'
import { Typeahead } from './typeahead'
import { Mounted, keydown, mount, settle } from './test-utils'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

const byText = (text: string, selector = '*') => [...document.querySelectorAll<HTMLElement>(selector)].find(x => x.textContent?.trim() === text)

function click (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

describe('Dropdown', () => {
    it('opens a menu and runs the selected item', async () => {
        const selected = vi.fn()
        mounted = mount(() => <Dropdown>
            <Dropdown.Toggle class='btn' caret>Menu</Dropdown.Toggle>
            <Dropdown.Menu>
                <Dropdown.Item onSelect={() => selected('rename')}>Rename</Dropdown.Item>
                <Dropdown.Divider />
                <Dropdown.Item onSelect={() => selected('delete')} class='text-danger'>Delete</Dropdown.Item>
            </Dropdown.Menu>
        </Dropdown>)
        const toggle = byText('Menu', 'button')!
        expect(toggle).toHaveClass('btn')
        expect(document.querySelector('.tabby-dropdown-menu')).toBeNull()

        click(toggle)
        await settle(10)
        const menu = document.querySelector('.tabby-dropdown-menu')!
        expect(menu).toBeInTheDocument()
        expect(menu.querySelectorAll('.tabby-dropdown-item')).toHaveLength(2)
        expect(menu.querySelector('.tabby-dropdown-divider')).toBeInTheDocument()

        click(byText('Delete', '.tabby-dropdown-item')!)
        await settle(10)
        expect(selected).toHaveBeenCalledWith('delete')
        expect(document.querySelector('.tabby-dropdown-menu')).toBeNull()
    })
})

describe('Nav', () => {
    it('switches content and marks the active link', async () => {
        const [tab, setTab] = createSignal('general')
        mounted = mount(() => <Nav value={tab()} onChange={setTab}>
            <Nav.List variant='pills'>
                <Nav.Link value='general'>General</Nav.Link>
                <Nav.Link value='advanced'>Advanced</Nav.Link>
            </Nav.List>
            <div class='tab-content'>
                <Nav.Content value='general'><p>general content</p></Nav.Content>
                <Nav.Content value='advanced'><p>advanced content</p></Nav.Content>
            </div>
        </Nav>)
        await settle(20)
        await settle()
        expect(document.querySelector('.tabby-nav')).toBeInTheDocument()
        expect(byText('General', '.tabby-nav-link')).toHaveAttribute('data-selected')
        expect(document.body.textContent).toContain('general content')
        expect(document.body.textContent).not.toContain('advanced content')

        click(byText('Advanced', '.tabby-nav-link')!)
        await settle(20)
        await settle()
        expect(tab()).toBe('advanced')
        expect(byText('Advanced', '.tabby-nav-link')).toHaveAttribute('data-selected')
        expect(byText('General', '.tabby-nav-link')).not.toHaveAttribute('data-selected')
        expect(document.body.textContent).toContain('advanced content')
        expect(document.body.textContent).not.toContain('general content')

        setTab('general')
        await settle(20)
        await settle()
        expect(document.body.textContent).toContain('general content')
    })
})

describe('Accordion', () => {
    it('expands one item at a time', async () => {
        mounted = mount(() => <Accordion>
            <Accordion.Item value='a'>
                <Accordion.Header>Alpha</Accordion.Header>
                <Accordion.Body>alpha body</Accordion.Body>
            </Accordion.Item>
            <Accordion.Item value='b'>
                <Accordion.Header>Beta</Accordion.Header>
                <Accordion.Body>beta body</Accordion.Body>
            </Accordion.Item>
        </Accordion>)
        await settle(20)
        await settle()
        expect(document.querySelectorAll('.tabby-accordion-item')).toHaveLength(2)
        expect(byText('Alpha', '.tabby-accordion-button')).not.toHaveAttribute('data-expanded')
        expect(document.body.textContent).not.toContain('alpha body')

        click(byText('Alpha', '.tabby-accordion-button')!)
        await settle(20)
        await settle()
        expect(document.body.textContent).toContain('alpha body')
        expect(byText('Alpha', '.tabby-accordion-button')).toHaveAttribute('data-expanded')

        click(byText('Beta', '.tabby-accordion-button')!)
        await settle(20)
        await settle()
        expect(document.body.textContent).toContain('beta body')
        expect(document.body.textContent).not.toContain('alpha body')
    })
})

describe('tooltip', () => {
    it('shows after the open delay, follows reactive text and hides on leave', async () => {
        const [text, setText] = createSignal('Close tab')
        mounted = mount(() => <button ref={tooltip(() => text(), { openDelay: 20 })}>x</button>)
        const button = document.querySelector('button')!
        button.dispatchEvent(new MouseEvent('mouseenter'))
        expect(document.querySelector('.tooltip')).toBeNull()
        await settle(40)
        const tip = document.querySelector('.tooltip.show[role=tooltip]')!
        expect(tip.querySelector('.tooltip-inner')!.textContent).toBe('Close tab')
        expect(button.getAttribute('aria-describedby')).toBe(tip.id)

        setText('Close other tabs')
        flush()
        expect(tip.querySelector('.tooltip-inner')!.textContent).toBe('Close other tabs')

        button.dispatchEvent(new MouseEvent('mouseleave'))
        expect(document.querySelector('.tooltip')).toBeNull()
        expect(button.hasAttribute('aria-describedby')).toBe(false)
    })

    it('does nothing for empty text and cleans up on dispose', async () => {
        mounted = mount(() => <button ref={tooltip('', { openDelay: 0 })}>x</button>)
        document.querySelector('button')!.dispatchEvent(new MouseEvent('mouseenter'))
        await settle()
        expect(document.querySelector('.tooltip')).toBeNull()
        mounted.dispose()
        mounted = mount(() => <button ref={tooltip('hi', { openDelay: 0 })}>x</button>)
        document.querySelector('button')!.dispatchEvent(new MouseEvent('mouseenter'))
        expect(document.querySelector('.tooltip')).toBeInTheDocument()
        mounted.dispose()
        mounted = null
        expect(document.querySelector('.tooltip')).toBeNull()
    })
})

describe('Typeahead', () => {
    const hosts = ['alpha.example.com', 'beta.example.com', 'gamma.local']

    function setup (extra: Record<string, unknown> = {}) {
        const [value, setValue] = createSignal('')
        const picked = vi.fn()
        mounted = mount(() => <Typeahead
            class='form-control'
            value={value()}
            onChange={setValue}
            search={term => hosts.filter(x => x.includes(term))}
            onSelectItem={picked}
            {...extra}
        />)
        const input = document.querySelector('input')!
        return { input, value, picked }
    }

    function type (input: HTMLInputElement, text: string) {
        input.focus()
        input.value = text
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    }

    it('suggests, navigates with the keyboard and picks with Enter', async () => {
        const { input, value, picked } = setup()
        type(input, 'example')
        await settle()
        let options = document.querySelectorAll('[role=option]')
        expect(options).toHaveLength(2)
        expect(input.getAttribute('aria-expanded')).toBe('true')
        expect(options[0]).toHaveAttribute('aria-selected', 'true')

        keydown(input, 'ArrowDown')
        flush()
        options = document.querySelectorAll('[role=option]')
        expect(options[1]).toHaveAttribute('aria-selected', 'true')
        expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id)

        keydown(input, 'Enter')
        await settle()
        expect(value()).toBe('beta.example.com')
        expect(input.value).toBe('beta.example.com')
        expect(picked).toHaveBeenCalledWith('beta.example.com')
        expect(document.querySelector('[role=listbox]')).toBeNull()
    })

    it('closes on Escape and when nothing matches; picks with a click', async () => {
        const { input, value } = setup()
        type(input, 'zzz')
        await settle()
        expect(document.querySelector('[role=listbox]')).toBeNull()

        type(input, 'a')
        await settle()
        expect(document.querySelectorAll('[role=option]')).toHaveLength(3)
        keydown(input, 'Escape')
        await settle()
        expect(document.querySelector('[role=listbox]')).toBeNull()

        type(input, 'gam')
        await settle()
        ;(document.querySelector('[role=option]') as HTMLElement).click()
        await settle()
        expect(value()).toBe('gamma.local')
    })

    it('openOnFocus shows suggestions for the current text (alwaysVisibleTypeahead)', async () => {
        const { input } = setup({ openOnFocus: true, search: async () => hosts })
        input.focus()
        input.dispatchEvent(new FocusEvent('focus'))
        await settle()
        expect(document.querySelectorAll('[role=option]')).toHaveLength(3)
    })
})

describe('form controls', () => {
    it('Checkbox and Toggle replace ngModel with checked + onChange', async () => {
        const [checked, setChecked] = createSignal(false)
        mounted = mount(() => <>
            <Checkbox checked={checked()} onChange={setChecked} text='Remember' />
            <Toggle checked={checked()} onChange={setChecked} aria-label='Enabled' />
        </>)
        const [box, toggle] = [...document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
        expect(document.querySelector('label')!.textContent).toBe('Remember')
        // Outlined in the foreground, which the theme keeps in contrast; the accent may not be
        const control = [...document.querySelectorAll('.tabby-checkbox div')].find(d => d.classList.contains('tw:size-4'))
        expect(control).toHaveClass('tw:border-muted-foreground')
        box.click()
        flush()
        expect(checked()).toBe(true)
        expect(toggle.checked).toBe(true)
        expect(document.querySelector('.tabby-toggle')).toHaveClass('active')
        toggle.click()
        flush()
        expect(checked()).toBe(false)
        expect(box.checked).toBe(false)
    })

    it('ColorPicker commits palette and hex values', async () => {
        const [color, setColor] = createSignal('#ff0000')
        mounted = mount(() => <ColorPicker value={color()} onChange={setColor} title='1' hint='Red' />)
        const trigger = document.querySelector<HTMLButtonElement>('.tabby-color-picker-trigger')!
        expect(trigger.style.background).toContain('255, 0, 0')
        click(trigger)
        await settle(10)
        ;(document.querySelector('[aria-label="#2196f3"]') as HTMLElement).click()
        flush()
        expect(color()).toBe('#2196f3')

        const hex = document.querySelector<HTMLInputElement>('input[aria-label="Hex color"]')!
        hex.value = 'not a color'
        hex.dispatchEvent(new Event('change', { bubbles: true }))
        flush()
        expect(color()).toBe('#2196f3')
        hex.value = '#ABCDEF'
        hex.dispatchEvent(new Event('change', { bubbles: true }))
        flush()
        expect(color()).toBe('#abcdef')
    })
})
