import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeContextMenu, showContextMenu } from './contextMenu'
import { keydown, settle } from './test-utils'

afterEach(async () => {
    closeContextMenu()
    await settle()
    document.body.innerHTML = ''
})

const items = () => [...document.querySelectorAll<HTMLElement>('.tabby-context-menu-item')]

function click (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

describe('showContextMenu', () => {
    it('renders items, separators, checks and submenus, and runs the selected item', async () => {
        const clicked: string[] = []
        showContextMenu([
            { label: 'Copy', sublabel: 'Ctrl+C', click: () => clicked.push('copy') },
            { type: 'separator' },
            { label: 'Disabled', enabled: false, click: () => clicked.push('disabled') },
            { label: 'Wrap', type: 'checkbox', checked: true, click: () => clicked.push('wrap') },
            { label: 'More', submenu: [{ label: 'Nested', click: () => clicked.push('nested') }] },
        ], { x: 10, y: 20 })
        await settle()
        const menu = document.querySelector('.tabby-context-menu')!
        expect(menu.getAttribute('role')).toBe('menu')
        expect(menu.querySelectorAll('hr, [role=separator]')).toHaveLength(1)
        expect(items().map(x => x.textContent)).toEqual(['CopyCtrl+C', 'Disabled', 'Wrap', 'More'])
        expect(items()[1]).toHaveAttribute('data-disabled')
        expect(items()[2]).toHaveAttribute('role', 'menuitemcheckbox')
        expect(items()[2]).toHaveAttribute('data-checked')
        expect(items()[3]).toHaveAttribute('aria-haspopup')

        click(items()[0])
        await settle()
        expect(clicked).toEqual(['copy'])
        expect(document.querySelector('.tabby-context-menu')).toBeNull()
        expect(document.querySelector('.tabby-context-menu-host')).toBeNull()
    })

    it('opens a submenu with the keyboard and runs its item', async () => {
        const clicked: string[] = []
        showContextMenu([{ label: 'More', submenu: [{ label: 'Nested', click: () => clicked.push('nested') }] }])
        await settle()
        const trigger = items()[0]
        trigger.focus()
        keydown(trigger, 'ArrowRight')
        await settle(20)
        const nested = items().find(x => x.textContent === 'Nested')!
        expect(nested).toBeDefined()
        keydown(nested, 'Enter')
        await settle(20)
        expect(clicked).toEqual(['nested'])
        expect(document.querySelector('.tabby-context-menu')).toBeNull()
    })

    it('closes on Escape and replaces an open menu', async () => {
        showContextMenu([{ label: 'One' }])
        await settle()
        showContextMenu([{ label: 'Two' }])
        await settle()
        expect(document.querySelectorAll('.tabby-context-menu')).toHaveLength(1)
        expect(document.querySelector('.tabby-context-menu')!.textContent).toContain('Two')

        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        expect(document.querySelector('.tabby-context-menu')).toBeNull()
    })

    it('gives focus back to what had it', async () => {
        const input = document.createElement('input')
        document.body.append(input)
        input.focus()
        showContextMenu([{ label: 'One' }])
        await vi.waitFor(() => expect(document.activeElement).not.toBe(input))
        closeContextMenu()
        await vi.waitFor(() => expect(document.activeElement).toBe(input))
    })
})
