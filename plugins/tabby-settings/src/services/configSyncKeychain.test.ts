import { describe, expect, it } from 'vitest'
import { KeychainSecret } from './configSyncKeychain'

describe('KeychainSecret', () => {
    /** A keychain whose first read answers only when told, as behind an unlock prompt */
    function slowKeychain () {
        const items = new Map<string, string>()
        let answer!: () => void
        const held = new Promise<void>(resolve => { answer = resolve })
        let reads = 0
        const keychain = {
            get: async (_: string, account: string) => {
                const value = items.get(account) ?? null
                if (!reads++) {
                    await held
                }
                return value
            },
            set: async (_: string, account: string, value: string) => { items.set(account, value) },
            delete: async (_: string, account: string) => { items.delete(account) },
        }
        const secret = new KeychainSecret({
            backend: { keychain } as any,
            logger: { warn: () => null } as any,
            label: 'password',
            available: () => true,
            owner: () => 'server',
            account: async owner => owner,
        })
        return { secret, items, answer }
    }

    it('keeps a secret stored while an earlier read was still running', async () => {
        const { secret, answer } = slowKeychain()
        const read = secret.refresh(true)
        await Promise.resolve()
        await secret.store('new')
        answer()
        await read
        expect(secret.get()).toBe('new')
    })

    it('stays empty when cleared while an earlier read was still running', async () => {
        const { secret, items, answer } = slowKeychain()
        items.set('server', 'old')
        const read = secret.refresh(true)
        await Promise.resolve()
        await secret.store(null)
        answer()
        await read
        expect(secret.get()).toBeNull()
    })
})
