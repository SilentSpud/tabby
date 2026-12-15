import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal } from 'solid-js'
import { Mounted, keydown, mount, settle } from '../test-utils'
import { Slider } from './slider'
import { NumberInput } from './number-input'
import { PasswordInput } from './password-input'
import { Kbd, KbdGroup } from './kbd'
import { Collapsible, CollapsibleChevron, CollapsibleContent, CollapsibleTrigger } from './collapsible'
import { PointPopover } from './popover'
import { ConfirmDialog } from './alert-dialog'
import { CommandEmpty, CommandInput, CommandItem, CommandList, CommandMenu } from './command'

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

describe('Slider', () => {
    it('steps with the arrow keys', async () => {
        const [value, setValue] = createSignal(50)
        mounted = mount(() => <Slider value={value()} onChange={setValue} min={0} max={100} step={5} aria-label='Volume' />)
        const input = document.querySelector<HTMLInputElement>('input[type=range]')!
        expect(input).toHaveAttribute('aria-label', 'Volume')
        input.focus()
        keydown(input, 'ArrowRight')
        await settle()
        expect(value()).toBe(55)
        keydown(input, 'ArrowLeft')
        await settle()
        keydown(input, 'ArrowLeft')
        await settle()
        expect(value()).toBe(45)
    })
})

describe('NumberInput', () => {
    it('steps with its buttons and reads typed numbers', async () => {
        const [value, setValue] = createSignal<number | null>(8080)
        mounted = mount(() => <NumberInput value={value()} onChange={setValue} min={1} max={65535} id='port' />)
        const input = document.querySelector<HTMLInputElement>('#port')!
        expect(input.value).toBe('8080')

        click(document.querySelector('[data-slot=number-input-increment]')!)
        await settle(10)
        expect(value()).toBe(8081)
        expect(input.value).toBe('8081')

        click(document.querySelector('[data-slot=number-input-decrement]')!)
        await settle(10)
        expect(value()).toBe(8080)
    })
})

describe('PasswordInput', () => {
    it('shows and hides the password', async () => {
        const onInput = vi.fn()
        mounted = mount(() => <PasswordInput value='' onInput={onInput} id='pw' />)
        const input = document.querySelector<HTMLInputElement>('#pw')!
        expect(input.type).toBe('password')
        expect(document.querySelector('.nf-fa-eye')).toBeInTheDocument()

        const toggle = document.querySelector<HTMLButtonElement>('[data-slot=password-input-toggle]')!
        click(toggle)
        await settle()
        expect(input.type).toBe('text')
        expect(toggle).toHaveAttribute('aria-pressed', 'true')
        expect(document.querySelector('.nf-fa-eye_slash')).toBeInTheDocument()

        click(toggle)
        await settle()
        expect(input.type).toBe('password')

        input.value = 'hunter2'
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await settle()
        expect(onInput).toHaveBeenCalledWith('hunter2')
    })
})

describe('Kbd', () => {
    it('renders keys', () => {
        mounted = mount(() => <KbdGroup><Kbd>Ctrl</Kbd><Kbd>K</Kbd></KbdGroup>)
        expect(document.querySelectorAll('kbd kbd')).toHaveLength(2)
    })
})

describe('Collapsible', () => {
    it('toggles its panel from the trigger and from `open`', async () => {
        const [open, setOpen] = createSignal(false)
        mounted = mount(() => <Collapsible open={open()} onOpenChange={setOpen}>
            <CollapsibleTrigger>Advanced<CollapsibleChevron /></CollapsibleTrigger>
            <CollapsibleContent>Hidden settings</CollapsibleContent>
        </Collapsible>)
        const trigger = byText('Advanced', 'button')!
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
        expect(byText('Hidden settings')).toBeUndefined()

        click(trigger)
        await settle(10)
        expect(open()).toBe(true)
        expect(trigger).toHaveAttribute('data-open')
        expect(byText('Hidden settings')).toBeInTheDocument()

        setOpen(false)
        await settle(10)
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
    })
})

describe('PointPopover', () => {
    it('renders at a point without a trigger and closes on Escape', async () => {
        const onClose = vi.fn()
        const [open, setOpen] = createSignal(true)
        mounted = mount(() => <PointPopover x={40} y={60} open={open()} onClose={() => {
            onClose()
            setOpen(false)
        }} title='Rename'>
            <input class='rename' />
        </PointPopover>)
        await settle(10)
        const content = document.querySelector('[data-slot=popover-content]')!
        expect(content).toBeInTheDocument()
        expect(content).toHaveTextContent('Rename')
        expect(content.querySelector('.rename')).toBeInTheDocument()

        keydown(content.querySelector('.rename')!, 'Escape')
        await settle(10)
        expect(onClose).toHaveBeenCalled()
        expect(document.querySelector('[data-slot=popover-content]')).toBeNull()
    })
})

describe('ConfirmDialog', () => {
    it('calls onConfirm and closes', async () => {
        const onConfirm = vi.fn()
        const [open, setOpen] = createSignal(true)
        mounted = mount(() => <ConfirmDialog
            open={open()}
            onOpenChange={setOpen}
            title='Delete profile?'
            description='This cannot be undone.'
            confirmLabel='Delete'
            destructive
            onConfirm={onConfirm}
        />)
        await settle(10)
        expect(byText('Delete profile?')).toBeInTheDocument()
        expect(byText('This cannot be undone.')).toBeInTheDocument()

        click(byText('Delete', 'button')!)
        await settle(10)
        expect(onConfirm).toHaveBeenCalledTimes(1)
        expect(open()).toBe(false)
    })

    it('does not confirm on Cancel', async () => {
        const onConfirm = vi.fn()
        const onClose = vi.fn()
        mounted = mount(() => <ConfirmDialog open title='Quit?' onClose={onClose} onConfirm={onConfirm} />)
        await settle(10)
        click(byText('Cancel', 'button')!)
        await settle(10)
        expect(onClose).toHaveBeenCalled()
        expect(onConfirm).not.toHaveBeenCalled()
    })
})

describe('CommandMenu', () => {
    it('renders items and runs the selected one', async () => {
        const selected = vi.fn()
        mounted = mount(() => <CommandMenu filter={false}>
            <CommandInput aria-label='Search' />
            <CommandEmpty>Nothing</CommandEmpty>
            <CommandList>
                <CommandItem value='ssh' onSelect={() => selected('ssh')}>SSH</CommandItem>
                <CommandItem value='serial' onSelect={() => selected('serial')}>Serial</CommandItem>
            </CommandList>
        </CommandMenu>)
        await settle()
        expect(document.querySelectorAll('[data-slot=command-item]')).toHaveLength(2)

        click(byText('Serial', '[data-slot=command-item]')!)
        await settle()
        expect(selected).toHaveBeenCalledWith('serial')

        const input = document.querySelector<HTMLInputElement>('[data-slot=command-input]')!
        input.focus()
        keydown(input, 'ArrowDown')
        keydown(input, 'Enter')
        await settle()
        expect(selected).toHaveBeenCalledTimes(2)
    })

    it('keeps every item with filter={false}', async () => {
        mounted = mount(() => <CommandMenu filter={false} query='zzz'>
            <CommandInput aria-label='Search' />
            <CommandList>
                <CommandItem value='ssh'>SSH</CommandItem>
            </CommandList>
        </CommandMenu>)
        await settle()
        expect(byText('SSH', '[data-slot=command-item]')).toBeVisible()
    })
})
