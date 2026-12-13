import { afterEach, describe, expect, it } from 'vitest'
import { flush } from 'solid-js'
import { ModalHost, ModalService } from '../ui/modal'
import { Mounted, mount, settle } from '../ui/test-utils'
import { QuickConnectModal, QuickConnectModalProps } from './quickConnectModal.component'
import { QuickConnectProfileProvider } from '../api/profileProvider'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

function open () {
    mounted = mount(() => <ModalHost />)
    const modals = mounted.injector.get(ModalService)
    const props: QuickConnectModalProps<string> = {
        profileName: 'Behind bastion',
        resolve: async input => input.trim() === 'bad' ? { error: 'Not a host' } : { target: input.trim(), summary: ['via bastion'], value: `resolved:${input.trim()}` },
    }
    return modals.open<QuickConnectModalProps<string>, string|null>(QuickConnectModal, props).result
}

const press = (target: EventTarget, type: 'keydown'|'keyup', key: string) =>
    target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
const input = () => document.querySelector<HTMLInputElement>('#quick-connect-host')!
const confirmBody = () => document.querySelector<HTMLElement>('.quick-connect-confirm')
const button = (label: string) => [...document.querySelectorAll('button')].find(x => x.textContent === label)!

async function typeHost (value: string) {
    input().value = value
    input().dispatchEvent(new Event('input', { bubbles: true }))
    flush()
    press(input(), 'keydown', 'Enter')
    await settle()
}

describe('QuickConnectModal', () => {
    it('asks for confirmation and ignores the Enter that submitted the host', async () => {
        const result = open()
        await settle()
        await typeHost('10.0.0.5')
        expect(confirmBody()!.querySelector('.quick-connect-target')!.textContent).toBe('10.0.0.5')
        expect(confirmBody()!.textContent).toContain('via bastion')

        // Still the same key press: not armed yet
        press(confirmBody()!, 'keydown', 'Enter')
        await settle()
        expect(confirmBody()).not.toBeNull()

        press(confirmBody()!, 'keyup', 'Enter')
        press(confirmBody()!, 'keydown', 'Enter')
        await expect(result).resolves.toBe('resolved:10.0.0.5')
    })

    it('shows errors and lets the host be changed', async () => {
        const result = open()
        await settle()
        await typeHost('bad')
        expect(confirmBody()).toBeNull()
        expect(document.querySelector('.quick-connect-error')!.textContent).toBe('Not a host')

        await typeHost('db-1')
        button('Change').click()
        await settle()
        expect(confirmBody()).toBeNull()
        expect(input()).not.toBeNull()

        await typeHost('db-2')
        button('Connect').click()
        await expect(result).resolves.toBe('resolved:db-2')
    })

    it('refuses a paste with line breaks', async () => {
        const result = open()
        await settle()
        const paste = new Event('paste', { bubbles: true, cancelable: true }) as any
        paste.clipboardData = { getData: () => 'host\nrm -rf /' }
        input().dispatchEvent(paste)
        flush()
        expect(input().value).toBe('')
        expect(document.querySelector('.quick-connect-error')).not.toBeNull()
        button('Cancel').click()
        await expect(result).resolves.toBeNull()
    })
})

describe('QuickConnectProfileProvider.applyQuickConnectTarget', () => {
    class Provider extends QuickConnectProfileProvider<any> {
        id = 'x'
        name = 'X'
        configDefaults = { options: { host: '', port: 22, user: 'root' } }
        async getBuiltinProfiles () { return [] }
        async getNewTabParameters (): Promise<any> { return null }
        getDescription () { return '' }
        quickConnect () { return null }
        intoQuickConnectString () { return null }
    }
    const template = { type: 'x', name: 'T', isQuickConnect: true, options: { port: 2200, user: 'ops', jumpHost: 'bastion' } }

    it('keeps the template\'s port, user and jump host unless the target names them', () => {
        const p = new Provider().applyQuickConnectTarget(template, { host: 'db-1' })
        expect(p).toMatchObject({ isQuickConnect: false, options: { host: 'db-1', port: 2200, user: 'ops', jumpHost: 'bastion' } })
        expect(template.options).not.toHaveProperty('host')
        expect(new Provider().applyQuickConnectTarget(template, { host: 'db-1', user: 'me', port: 22 }).options).toMatchObject({ user: 'me', port: 22 })
    })
})
