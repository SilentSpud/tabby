import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendError, type VaultBiometricAPI } from '../api/backend'
import type { UnlockVaultProps, UnlockVaultResult } from '../components/unlockVaultModal.component.tsx'
import { encryptVault, type StoredVault } from './vault.crypto'
import { VaultService } from './vault.service'

const CONTENT = { config: null, secrets: [{ type: 't', key: {}, value: 'v' }] }

/**
 * A service whose unlock dialog either types `passphrase` or presses the biometric button.
 * `nativeContent` is what the fake native session decrypts to.
 */
function vaultService (options: { answer: 'passphrase'|'biometric'|'cancel', enrolled?: boolean, native?: Partial<VaultBiometricAPI> }) {
    const prompts: UnlockVaultProps[] = []
    const modals = {
        open: (_component: unknown, props: UnlockVaultProps) => {
            prompts.push(props)
            const result = (async (): Promise<UnlockVaultResult|null> => {
                if (options.answer === 'biometric') {
                    await props.biometric!.unlock(5)
                    return { passphrase: '', biometric: true, rememberFor: 5 }
                }
                return options.answer === 'passphrase' ? { passphrase: 'pw', rememberFor: 5 } : null
            })()
            return { result }
        },
    }
    const vaultBiometric: VaultBiometricAPI = {
        status: vi.fn(async () => ({ method: 'windows-hello' as const, enrolled: options.enrolled ?? true })),
        enroll: vi.fn(async () => undefined),
        unlock: vi.fn(async () => undefined),
        disable: vi.fn(async () => true),
        decrypt: vi.fn(async () => CONTENT),
        encrypt: vi.fn(async () => ({ version: 2, native: true })),
        endSession: vi.fn(async () => undefined),
        ...options.native,
    }
    const notifications = { error: vi.fn() }
    const service: VaultService = new (VaultService as any)(notifications, modals, { vaultBiometric })
    return { service, prompts, vaultBiometric, notifications }
}

async function withStore (service: VaultService, store: StoredVault): Promise<void> {
    service.setStore(store)
}

describe('VaultService biometric unlock', () => {
    let current: VaultService|null = null
    afterEach(() => current?.forgetPassphrase())

    it('opens with the native session and never sees the passphrase', async () => {
        const { service, prompts, vaultBiometric } = vaultService({ answer: 'biometric' })
        current = service
        const store = await encryptVault(CONTENT, 'pw')
        await withStore(service, store)

        expect(await service.load()).toEqual(CONTENT)
        expect(prompts[0].biometric?.method).toBe('windows-hello')
        expect(vaultBiometric.unlock).toHaveBeenCalledWith(store, 5)
        expect(vaultBiometric.decrypt).toHaveBeenCalledWith(store)

        await service.save(CONTENT)
        expect(vaultBiometric.encrypt).toHaveBeenCalledWith(CONTENT, store)
        expect(service.store).toEqual({ version: 2, native: true })
        expect(prompts).toHaveLength(1)

        service.forgetPassphrase()
        expect(vaultBiometric.endSession).toHaveBeenCalled()
        expect(service.isOpen()).toBe(false)
    })

    it('asks again when the native session has ended', async () => {
        let calls = 0
        const { service, prompts } = vaultService({
            answer: 'biometric',
            native: {
                decrypt: vi.fn(async () => {
                    if (calls++ === 0) {
                        throw new BackendError('locked', 'the vault is locked')
                    }
                    return CONTENT
                }),
            },
        })
        current = service
        await withStore(service, await encryptVault(CONTENT, 'pw'))
        expect(await service.load()).toEqual(CONTENT)
        expect(prompts).toHaveLength(2)
    })

    it('offers no biometric button when not enrolled or for a format 1 vault', async () => {
        const notEnrolled = vaultService({ answer: 'passphrase', enrolled: false })
        current = notEnrolled.service
        await withStore(notEnrolled.service, await encryptVault(CONTENT, 'pw'))
        expect(await notEnrolled.service.load()).toEqual(CONTENT)
        expect(notEnrolled.prompts[0].biometric).toBeUndefined()
        notEnrolled.service.forgetPassphrase()

        const v1 = vaultService({ answer: 'cancel' })
        current = v1.service
        await withStore(v1.service, { version: 1, contents: '', keySalt: '00', iv: '00' })
        await expect(v1.service.load()).rejects.toThrow('Vault unlock cancelled')
        expect(v1.prompts[0].biometric).toBeUndefined()
    })

    it('drops the enrolment when the passphrase is set', async () => {
        const { service, vaultBiometric } = vaultService({ answer: 'passphrase' })
        current = service
        await withStore(service, await encryptVault(CONTENT, 'pw'))
        await service.save(CONTENT, 'new passphrase')
        expect(vaultBiometric.disable).toHaveBeenCalled()
    })

    it('enrols with the typed passphrase and the current vault', async () => {
        const { service, vaultBiometric } = vaultService({ answer: 'cancel' })
        current = service
        const store = await encryptVault(CONTENT, 'pw')
        await withStore(service, store)
        await service.enrollBiometric('pw')
        expect(vaultBiometric.enroll).toHaveBeenCalledWith('pw', store)
    })

    // Was plugins/tabby-core/test/vaultPassphrase.test.mjs (Eugeny/tabby#11985: an empty passphrase looped the encrypted config boot)
    it('getPassphrase: empty Enter, cancel and dismiss reject as a cancelled unlock', async () => {
        for (const result of [
            Promise.resolve({ passphrase: undefined, rememberFor: 1 }),
            Promise.resolve({ passphrase: '', rememberFor: 1 }),
            Promise.resolve(null),
            Promise.reject(new Error('dismissed')),
        ]) {
            const { service } = vaultService({ answer: 'cancel' })
            ;(service as any).modals = { open: () => ({ result }) }
            await expect(service.getPassphrase()).rejects.toThrow('Vault unlock cancelled')
        }
        const { service } = vaultService({ answer: 'passphrase' })
        current = service
        expect(await service.getPassphrase()).toBe('pw')
    })

    it('getPassphrase asks for the passphrase even with a native session open', async () => {
        const { service, prompts } = vaultService({ answer: 'biometric' })
        current = service
        await withStore(service, await encryptVault(CONTENT, 'pw'))
        await service.load()
        // The dialog for getPassphrase() is opened without the biometric button
        await expect(service.getPassphrase()).rejects.toThrow()
        expect(prompts[1].biometric).toBeUndefined()
    })
})

describe('VaultService overlapping changes', () => {
    let current: VaultService|null = null
    afterEach(() => current?.forgetPassphrase())

    const secret = (id: string, value = id) => ({ type: 't', key: { id }, value })
    const values = async (service: VaultService) => (await service.load())!.secrets.map(s => s.value)

    async function openVault (secrets: string[]) {
        const result = vaultService({ answer: 'passphrase', enrolled: false })
        current = result.service
        await withStore(result.service, await encryptVault({ config: null, secrets: secrets.map(x => secret(x)) }, 'pw'))
        return result
    }

    it('keeps every overlapping add, update and removal', async () => {
        const { service, prompts } = await openVault(['a', 'b', 'c', 'd'])
        await Promise.all([
            service.removeSecret('t', { id: 'a' }),
            service.addSecret(secret('e')),
            service.removeSecret('t', { id: 'b' }),
            service.updateSecret(secret('c'), secret('c', 'changed')),
            service.addSecret(secret('f')),
        ])
        expect(await values(service)).toEqual(['changed', 'd', 'e', 'f'])
        expect(prompts).toHaveLength(1)
    })

    it('goes on after a change that fails to save', async () => {
        const { service } = await openVault(['a', 'b'])
        vi.spyOn(service, 'encrypt').mockRejectedValueOnce(new Error('disk'))
        const results = await Promise.allSettled([
            service.removeSecret('t', { id: 'a' }),
            service.removeSecret('t', { id: 'b' }),
            service.addSecret(secret('c')),
        ])
        expect(results.map(x => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
        expect(await values(service)).toEqual(['a', 'c'])
    })

    it('cancels waiting changes with one dialog, and later ones ask again', async () => {
        const options = { answer: 'cancel' as 'passphrase'|'cancel', enrolled: false }
        const { service, prompts } = vaultService(options)
        current = service
        await withStore(service, await encryptVault({ config: null, secrets: [secret('a'), secret('b')] }, 'pw'))
        const results = await Promise.allSettled(['a', 'b'].map(id => service.removeSecret('t', { id })))
        expect(results.map(x => x.status)).toEqual(['rejected', 'rejected'])
        expect(prompts).toHaveLength(1)

        options.answer = 'passphrase'
        await service.removeSecret('t', { id: 'a' })
        expect(await values(service)).toEqual(['b'])
    })

    it('does not bring back a vault disabled during a change', async () => {
        const { service } = await openVault(['a'])
        const encrypt = vi.spyOn(service, 'encrypt')
        const added = service.addSecret(secret('b'))
        await vi.waitFor(() => expect(encrypt).toHaveBeenCalled())
        await Promise.all([added, service.setEnabled(false), service.addSecret(secret('c'))])
        expect(service.isEnabled()).toBe(false)
    })

    it('does not deadlock when a content change starts another one', async () => {
        const { service } = await openVault([])
        let nested: Promise<void>|undefined
        service.contentChanged$.subscribe(() => {
            // Like ConfigService saving an encrypted config
            nested ??= service.load().then(vault => service.encrypt(vault!)).then(() => service.addSecret(secret('b')))
        })
        await service.addSecret(secret('a'))
        expect(nested).toBeDefined()
        await nested!
        expect(await values(service)).toEqual(['a', 'b'])
    })

    it('changes the passphrase without losing overlapping changes', async () => {
        const { service } = await openVault(['a'])
        await Promise.all([service.addSecret(secret('b')), service.changePassphrase('new'), service.addSecret(secret('c'))])
        expect((await service.load('new'))!.secrets.map(s => s.value)).toEqual(['a', 'b', 'c'])
    })

    it('leaves the vault as it was after a cancelled or failed passphrase change', async () => {
        const options = { answer: 'cancel' as 'passphrase'|'cancel', enrolled: false }
        const { service } = vaultService(options)
        current = service
        const store = await encryptVault({ config: null, secrets: [secret('a')] }, 'pw')
        await withStore(service, store)
        await expect(service.changePassphrase('new')).rejects.toThrow('Vault unlock cancelled')
        options.answer = 'passphrase'
        vi.spyOn(service, 'encrypt').mockRejectedValueOnce(new Error('failed'))
        await expect(service.changePassphrase('new')).rejects.toThrow('failed')
        expect(service.store).toBe(store)
        await service.addSecret(secret('b'))
        expect((await service.load('pw'))!.secrets.map(s => s.value)).toEqual(['a', 'b'])
    })

    it('enables the vault and changes its passphrase in turn with other changes', async () => {
        const { service } = vaultService({ answer: 'passphrase', enrolled: false })
        current = service
        service.setStore(null as any)
        await Promise.all([service.setEnabled(true, 'pw'), service.addSecret(secret('a'))])
        expect(await values(service)).toEqual(['a'])
        const vault = (await service.load())!
        await Promise.all([service.save(vault, 'new'), service.addSecret(secret('b'))])
        expect((await service.load('new'))!.secrets.map(s => s.value)).toEqual(['a', 'b'])
    })
})
