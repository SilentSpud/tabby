import { afterEach, describe, expect, it } from 'vitest'
import { flush } from 'solid-js'
import { ModalHost, ModalService } from '../ui/modal'
import { Mounted, keydown, mount, settle } from '../ui/test-utils'
import { showConfirmModal } from './confirmModal.component'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

function setup () {
    mounted = mount(() => <ModalHost />)
    return { modals: mounted.injector.get(ModalService) }
}

const button = (label: string) => [...document.querySelectorAll('button')].find(x => x.textContent === label)!

describe('ConfirmModal', () => {
    it('shows the message and detail and answers with the button and checkbox', async () => {
        const { modals } = setup()
        const result = showConfirmModal(modals, {
            message: 'Open it?',
            detail: 'line 1\nline 2',
            buttons: ['Open', 'Cancel'],
            checkboxLabel: 'Don\'t ask again',
        })
        await settle()
        expect(document.querySelector('.confirm-message')!.textContent).toBe('Open it?')
        expect(document.querySelector('pre.confirm-detail')!.textContent).toBe('line 1\nline 2')
        const dialog = document.querySelector('[role=alertdialog]')!
        expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Open it?')
        expect(document.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent).toBe('line 1\nline 2')

        const checkbox = document.querySelector<HTMLInputElement>('input[type=checkbox]')!
        expect(checkbox.checked).toBe(false)
        checkbox.click()
        flush()
        button('Open').click()
        await expect(result).resolves.toEqual({ response: 0, checkboxChecked: true })
    })

    it('has no checkbox unless asked for, and answers cancelId when dismissed', async () => {
        const { modals } = setup()
        const result = showConfirmModal(modals, { message: 'Sure?', buttons: ['Yes', 'No'] })
        await settle()
        expect(document.querySelector('input[type=checkbox]')).toBeNull()
        expect(document.querySelector('pre')).toBeNull()
        keydown(document.activeElement ?? document.body, 'Escape')
        await expect(result).resolves.toEqual({ response: 1, checkboxChecked: false })
    })
})
