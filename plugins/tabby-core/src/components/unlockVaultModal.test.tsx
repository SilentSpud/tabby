import { afterEach, describe, expect, it } from 'vitest'
import { flush } from 'solid-js'
import { ModalHost, ModalService } from '../ui/modal'
import { Mounted, keydown, mount, settle } from '../ui/test-utils'
import { UnlockVaultModal, UnlockVaultResult } from './unlockVaultModal.component'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    localStorage.clear()
})

function open () {
    mounted = mount(() => <ModalHost />)
    return mounted.injector.get(ModalService).open<object, UnlockVaultResult | null>(UnlockVaultModal, {}).result
}

describe('UnlockVaultModal', () => {
    it('focuses the passphrase and submits it with Enter', async () => {
        const result = open()
        await settle(10)
        const input = document.querySelector<HTMLInputElement>('input[type=password]')!
        expect(document.activeElement).toBe(input)
        keydown(input, 'Enter')
        await settle()
        input.value = 'secret'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        flush()
        keydown(input, 'Enter')
        await expect(result).resolves.toEqual({ passphrase: 'secret', rememberFor: 1 })
    })

    it('closes with null on Escape', async () => {
        const result = open()
        await settle(10)
        keydown(document.querySelector<HTMLInputElement>('input[type=password]')!, 'Escape')
        await expect(result).resolves.toBeNull()
    })
})
