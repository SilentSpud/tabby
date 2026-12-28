import { describe, expect, it, vi } from 'vitest'
import { of } from 'rxjs'
import { VaultService, type VaultSecret } from 'tabby-core'
import { parseOtpSecret } from 'tabby-terminal'
import { SSHProfilesService } from '../profiles'
import { PasswordStorageService, sshOtpVaultKey } from './passwordStorage.service'

function fakeVault (secrets: VaultSecret[] = []) {
    const store = { secrets }
    return {
        ready$: of(true),
        isEnabled: () => true,
        load: async () => store,
        addSecret: VaultService.prototype.addSecret,
        removeSecret: VaultService.prototype.removeSecret,
        getSecret: VaultService.prototype.getSecret,
        keyMatches: (VaultService.prototype as any).keyMatches,
        changeSecrets: (VaultService.prototype as any).changeSecrets,
        enqueue: (change: () => Promise<void>) => change(),
        save: async () => undefined,
        write (): Promise<void> { return this.save() },
        get secrets () { return store.secrets },
    }
}

const profile = (options: Record<string, unknown>) => ({ type: 'ssh', id: 'p', name: 'p', options }) as any

describe('the ssh:otp vault key', () => {
    it('keeps the shape existing vaults hold', () => {
        // the vault is saved as JSON: these strings are what users' vaults contain
        expect(JSON.stringify(sshOtpVaultKey(profile({ host: 'h.example.com', user: 'alice', port: 2222 }))))
            .toBe('{"user":"alice","host":"h.example.com","port":2222}')
        expect(JSON.stringify(sshOtpVaultKey(profile({ host: 'h.example.com', user: 'alice' }))))
            .toBe('{"user":"alice","host":"h.example.com"}')
        expect(JSON.stringify(sshOtpVaultKey(profile({ host: 'h', user: 'alice', port: 22 }), 'bob')))
            .toBe('{"user":"bob","host":"h","port":22}')
    })

    it('is the key PasswordStorageService saves under and the SSH provider looks up', async () => {
        const vault = fakeVault()
        const storage = new PasswordStorageService(vault as any, {} as any)
        const p = profile({ host: 'h', user: 'alice', port: 2222 })
        await storage.saveOtpSecret(p, parseOtpSecret('JBSWY3DPEHPK3PXP'))
        expect(vault.secrets.map(s => [s.type, JSON.stringify(s.key)])).toEqual([['ssh:otp', '{"user":"alice","host":"h","port":2222}']])

        const target = SSHProfilesService.prototype.getVerificationTarget(p, 'alice')
        expect(target.connectionKey).toEqual(vault.secrets[0].key)
        expect(await storage.hasOtpSecret(p)).toBe(true)
        await storage.deleteOtpSecret(p)
        expect(vault.secrets).toEqual([])
    })

    it('gives no key to a profile without a host', () => {
        const target = SSHProfilesService.prototype.getVerificationTarget(profile({ host: '', user: 'alice' }))
        expect(target.connectionKey).toBeNull()
        expect(target.port).toBe(22)
    })
})

describe('PasswordStorageService with a vault', () => {
    const p = profile({ host: 'h', user: 'alice' })
    const operations: [string, (storage: PasswordStorageService) => Promise<void>][] = [
        ['savePassword', s => s.savePassword(p, 'secret')],
        ['deletePassword', s => s.deletePassword(p)],
        ['savePrivateKeyPassword', s => s.savePrivateKeyPassword('id', 'secret')],
        ['deletePrivateKeyPassword', s => s.deletePrivateKeyPassword('id')],
    ]

    it.each(operations)('%s waits for the vault to be written and passes its errors on', async (_name, run) => {
        const vault = fakeVault()
        let finish!: () => void
        vault.save = () => new Promise(resolve => { finish = () => resolve(undefined) })
        let done = false
        const pending = run(new PasswordStorageService(vault as any, {} as any)).then(() => { done = true })
        await new Promise(resolve => setTimeout(resolve))
        expect(done).toBe(false)
        finish()
        await pending

        vault.save = async () => { throw new Error('Vault unlock cancelled') }
        await expect(run(new PasswordStorageService(vault as any, {} as any))).rejects.toThrow('Vault unlock cancelled')
    })
})

describe('deleting an SSH profile', () => {
    it('reports a password that could not be removed', async () => {
        const error = vi.fn()
        const provider = {
            passwordStorage: { deletePassword: async () => { throw new Error('Vault unlock cancelled') } },
            translate: { instant: (x: string) => x },
            injector: { get: () => ({ error }) },
        }
        SSHProfilesService.prototype.deleteProfile.call(provider as any, profile({ host: 'h', user: 'alice' }))
        await new Promise(resolve => setTimeout(resolve))
        expect(error).toHaveBeenCalledExactlyOnceWith('Could not remove the saved password', 'Vault unlock cancelled')
    })
})
