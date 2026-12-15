import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import { ConfigService, PlatformService, bootstrapPlugins, type Injector } from 'tabby-core'
import { BOOTSTRAP_DATA } from '../../../../frontend/src/boot/boot'
import { builtinPlugins } from '../../../../frontend/src/builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from '../../../../frontend/src/platform/browser'
import { Mounted, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { BUILTIN_OTP_RULE_ID } from '../features/secondaryVerification/rules'
import { SecondaryVerificationSettingsTab } from './secondaryVerificationSettingsTab.component'

vi.mock('../../../tabby-core/src/ui/monaco', () => import('../../../tabby-core/src/ui/monaco.fake'))

async function boot (): Promise<Injector> {
    localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\n')
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{ provide: BOOTSTRAP_DATA, useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' } }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    return injector
}

function input (el: HTMLInputElement, value: string) {
    el.value = value
    el.dispatchEvent(new InputEvent('input', { bubbles: true }))
}

const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label) as HTMLButtonElement
const status = () => document.querySelector('[role=status]')?.textContent ?? ''

let mounted: Mounted|null = null
beforeEach(() => localStorage.clear())
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

describe('SecondaryVerificationSettingsTab', () => {
    it('lists the built-in rule, tests prompts, and adds, edits and deletes rules', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        mounted = mount(() => <SecondaryVerificationSettingsTab />, [], injector)
        await settle(10)

        expect(document.body.textContent).toContain('Authenticator codes at SSH login')
        expect(document.body.textContent).toContain('Built in')

        const testField = document.querySelector('input[placeholder="Paste a prompt to see which rule answers it"]') as HTMLInputElement
        input(testField, 'Verification code:')
        await settle()
        expect(status()).toContain('Answered by: Authenticator codes at SSH login')
        input(testField, 'Bastion PIN:')
        await settle()
        expect(status()).toContain('No enabled rule matches')

        button('New rule').click()
        await settle(10)
        expect(config.store.secondaryVerification.rules.map((r: any) => r.id)[0]).toBe(BUILTIN_OTP_RULE_ID)
        expect(config.store.secondaryVerification.rules).toHaveLength(2)

        const promptField = document.querySelector('input[aria-label="Prompt"]') as HTMLInputElement
        input(promptField, 'Bastion PIN')
        await settle(10)
        expect(config.store.secondaryVerification.rules[1].prompt).toBe('Bastion PIN')
        input(testField, 'Bastion PIN: ')
        await settle()
        expect(status()).toContain('Answered by: Unnamed rule')

        const name = document.querySelector('input[placeholder="Unnamed rule"]') as HTMLInputElement
        input(name, 'Bastion')
        await settle(10)
        expect(status()).toContain('Answered by: Bastion')

        vi.spyOn(injector.get(PlatformService), 'showMessageBox').mockResolvedValue({ response: 0 } as any)
        const deletes = [...document.querySelectorAll('button[aria-label="Delete"]')] as HTMLButtonElement[]
        deletes[0].click()
        await settle(10)
        expect(config.store.secondaryVerification.rules.map((r: any) => r.name)).toEqual(['Bastion'])
        button('Restore the built-in SSH authenticator rule').click()
        await settle(10)
        expect(config.store.secondaryVerification.rules.map((r: any) => r.id)).toContain(BUILTIN_OTP_RULE_ID)
    })

    it('explains why a rule with a broad host pattern answers nothing', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        mounted = mount(() => <SecondaryVerificationSettingsTab />, [], injector)
        await settle(10)
        button('New rule').click()
        await settle(10)
        expect(document.body.textContent).toContain('This rule answers nothing until it names a host or picks profiles')

        const host = document.querySelector('input[aria-label="Host"]') as HTMLInputElement
        input(host, '*.com')
        await settle(10)
        expect(config.store.secondaryVerification.rules[1].host).toBe('*.com')
        expect(document.body.textContent).toContain('"*.com" matches hosts anyone could set up')

        input(host, '*.example.com')
        await settle(10)
        expect(document.body.textContent).not.toContain('This rule answers nothing')
    })
})
