import { describe, expect, it } from 'vitest'
import { of } from 'rxjs'
import { VaultService, type VaultSecret } from 'tabby-core'
import {
    BUILTIN_OTP_RULE, SecondaryVerificationRule, SecondaryVerificationService, VerificationSession, parseOtpSecret, registerVerificationTargetProvider,
    targetForProfile, totp,
} from 'tabby-terminal'
import { TerminalConfigProvider } from '../../../tabby-terminal/src/config'
import { SSHProfilesService } from '../profiles'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { KeyboardInteractivePromptInfo, planKeyboardInteractiveAnswers, refreshPrefilledCodes } from './keyboardInteractiveAnswers'

const SEED = 'JBSWY3DPEHPK3PXP'

// what the provider's constructor does in the app
registerVerificationTargetProvider('ssh', { getVerificationTarget: SSHProfilesService.prototype.getVerificationTarget })

/** A vault with the real lookup (VaultService.getSecret) over a plain list */
function fakeVault (secrets: VaultSecret[] = [], enabled = true) {
    return {
        ready$: of(true),
        isEnabled: () => enabled,
        load: async () => ({ secrets }),
        addSecret: async (secret: VaultSecret) => { secrets.push(secret) },
        keyMatches: (VaultService.prototype as any).keyMatches,
        getSecret: VaultService.prototype.getSecret,
        secrets,
    }
}

const translate = { instant: (key: string, params?: Record<string, unknown>) => key.replace(/\{(\w+)\}/g, (_m, name) => String(params?.[name])) }

function setup (rules: SecondaryVerificationRule[], vault = fakeVault()) {
    const config = { store: { secondaryVerification: { rules } } }
    const service = new SecondaryVerificationService(config as any, vault as any, { notice () {} } as any, translate as any)
    return { service, vault }
}

const otpPrompt: KeyboardInteractivePromptInfo = { prompt: 'Verification code: ', echo: true, isPassword: false }
const passwordPrompt: KeyboardInteractivePromptInfo = { prompt: 'Password: ', echo: false, isPassword: true }

async function plan (
    service: SecondaryVerificationService,
    session: VerificationSession,
    profile: any,
    prompts: KeyboardInteractivePromptInfo[],
    extra: { savedPassword?: string|null, passwordAnswered?: boolean } = {},
) {
    const target = targetForProfile(profile)
    return planKeyboardInteractiveAnswers(prompts, {
        findRule: text => session.find(text, 'keyboard-interactive', target),
        answer: rule => service.answer(rule, target),
        savedPassword: extra.savedPassword ?? null,
        passwordAnswered: extra.passwordAnswered ?? false,
    })
}

describe('automatic secondary verification at SSH login', () => {
    it('is on by default with the built-in rule', () => {
        const defaults = new TerminalConfigProvider().defaults as any
        expect(defaults.secondaryVerification.rules).toEqual([BUILTIN_OTP_RULE])
    })

    it.each([
        ['without a port', { host: 'h', user: 'alice' }],
        ['with a port', { host: 'h', user: 'alice', port: 2222 }],
    ])('answers with an authenticator secret saved before rules existed (%s)', async (_name, options) => {
        const profile = { type: 'ssh', id: 'p', name: 'p', options }
        const vault = fakeVault()
        // saved the way the profile settings always have
        await new PasswordStorageService(vault as any, {} as any).saveOtpSecret(profile as any, parseOtpSecret(SEED))
        expect(vault.secrets[0].type).toBe('ssh:otp')

        const { service } = setup([structuredClone(BUILTIN_OTP_RULE)], vault)
        const session = service.createSession()
        const result = await plan(service, session, profile, [otpPrompt])
        expect(result.automatic).toBe(true)
        expect(result.responses).toEqual([await totp(parseOtpSecret(SEED))])
    })

    it('looks the secret up under the user the profile saved it with, not one resolved at login', async () => {
        const profile = { type: 'ssh', id: 'p', name: 'p', options: { host: 'h', user: '$USER' } }
        const vault = fakeVault()
        await new PasswordStorageService(vault as any, {} as any).saveOtpSecret(profile as any, parseOtpSecret(SEED))
        const { service } = setup([structuredClone(BUILTIN_OTP_RULE)], vault)
        const target = targetForProfile(profile, 'alice')
        expect(target.user).toBe('alice')
        const answer = await service.answer(BUILTIN_OTP_RULE, target)
        expect(answer?.value).toBe(await totp(parseOtpSecret(SEED)))
    })

    it('still finds a secret saved without a host', async () => {
        const vault = fakeVault([{ type: 'ssh:otp', key: { user: 'alice', host: '', port: undefined }, value: `otpauth://totp/?secret=${SEED}` }])
        const { service } = setup([structuredClone(BUILTIN_OTP_RULE)], vault)
        const result = await plan(service, service.createSession(), { type: 'ssh', options: { host: 'h', user: 'alice' } }, [otpPrompt])
        expect(result.automatic).toBe(true)
    })

    it('fires each rule once per login, and the saved password once', async () => {
        const profile = { type: 'ssh', options: { host: 'h', user: 'alice' } }
        const vault = fakeVault([{ type: 'ssh:otp', key: { user: 'alice', host: 'h', port: undefined }, value: SEED }])
        const { service } = setup([structuredClone(BUILTIN_OTP_RULE)], vault)
        const session = service.createSession()

        const first = await plan(service, session, profile, [passwordPrompt, otpPrompt], { savedPassword: 'pw' })
        expect(first.automatic).toBe(true)
        expect(first.responses[0]).toBe('pw')
        for (const source of first.sources) {
            if (source?.kind === 'rule') {
                session.markFired(source.rule)
            }
        }

        // the server asks again (a wrong code): shown to the user, with nothing typed for them
        const again = await plan(service, session, profile, [otpPrompt], { savedPassword: 'pw', passwordAnswered: true })
        expect(again.automatic).toBe(false)
        expect(again.responses).toEqual([''])
        const password = await plan(service, session, profile, [passwordPrompt], { savedPassword: 'pw', passwordAnswered: true })
        expect(password.automatic).toBe(false)
    })

    it('stays out of the way past the time window, without a secret, or with the vault off', async () => {
        const profile = { type: 'ssh', options: { host: 'h', user: 'alice' } }
        const secret = { type: 'ssh:otp', key: { user: 'alice', host: 'h', port: undefined }, value: SEED }

        const late = setup([structuredClone(BUILTIN_OTP_RULE)], fakeVault([secret]))
        const expired = late.service.createSession(Date.now() - (BUILTIN_OTP_RULE.windowSeconds + 1) * 1000)
        expect((await plan(late.service, expired, profile, [otpPrompt])).automatic).toBe(false)

        const none = setup([structuredClone(BUILTIN_OTP_RULE)], fakeVault([]))
        expect((await plan(none.service, none.service.createSession(), profile, [otpPrompt])).automatic).toBe(false)

        const off = setup([structuredClone(BUILTIN_OTP_RULE)], fakeVault([secret], false))
        expect((await plan(off.service, off.service.createSession(), profile, [otpPrompt])).automatic).toBe(false)
    })

    it('answers with a chosen vault entry, matching the target', async () => {
        const rule: SecondaryVerificationRule = {
            ...structuredClone(BUILTIN_OTP_RULE),
            id: 'duo',
            prompt: 'Duo passcode',
            regex: false,
            host: '*.example.corp',
            answer: { kind: 'vault', type: 'secret', key: { id: 'k', description: 'Duo' } },
        }
        const vault = fakeVault([{ type: 'secret', key: { id: 'k', description: 'Duo' }, value: 'hunter2' }])
        const { service } = setup([rule], vault)
        const prompt = { prompt: 'Duo passcode: ', echo: false, isPassword: false }
        expect((await plan(service, service.createSession(), { type: 'ssh', options: { host: 'b.example.corp', user: 'u' } }, [prompt])).responses).toEqual(['hunter2'])
        expect((await plan(service, service.createSession(), { type: 'ssh', options: { host: 'b.example.home', user: 'u' } }, [prompt])).automatic).toBe(false)
    })

    it('prefills only what does not show in clear, and refreshes a code left as it was', async () => {
        const rules: SecondaryVerificationRule[] = [
            { ...structuredClone(BUILTIN_OTP_RULE), id: 'code', host: 'h', answer: { kind: 'vault', type: 'totp', key: { id: 't' } } },
            { ...structuredClone(BUILTIN_OTP_RULE), id: 'pin', host: 'h', prompt: 'PIN', answer: { kind: 'vault', type: 'secret', key: { id: 's' } } },
        ]
        const vault = fakeVault([
            { type: 'totp', key: { id: 't' }, value: `otpauth://totp/?secret=${SEED}` },
            { type: 'secret', key: { id: 's' }, value: 'pin-value' },
        ])
        const { service } = setup(rules, vault)
        const prompts = [otpPrompt, { prompt: 'PIN: ', echo: true, isPassword: false }, { prompt: 'Favourite colour: ', echo: true, isPassword: false }]
        const result = await plan(service, service.createSession(), { type: 'ssh', options: { host: 'h', user: 'u' } }, prompts)
        expect(result.automatic).toBe(false)
        expect(result.responses[0]).toMatch(/^\d{6}$/)
        expect(result.responses[1]).toBe('')

        const stale = { ...result, responses: ['000000', '', ''] }
        const refreshed = await refreshPrefilledCodes(stale, ['000000', 'typed', 'blue'])
        expect(refreshed[0]).toMatch(/^\d{6}$/)
        expect(refreshed.slice(1)).toEqual(['typed', 'blue'])
        expect(await refreshPrefilledCodes(stale, ['123456', '', ''])).toEqual(['123456', '', ''])
    })
})
