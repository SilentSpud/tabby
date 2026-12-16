import { afterEach, describe, expect, it, vi } from 'vitest'
import { TabRecoveryService } from './tabRecovery.service'
import type { RecoveryToken } from '../api/tabRecovery'

/** A TabRecoveryService with just what `recoverTabs` touches, recording the tokens it recovers */
function service (recoverTabsHistory: boolean) {
    const self = Object.create(TabRecoveryService.prototype) as TabRecoveryService
    const recovered: RecoveryToken[] = []
    Object.assign(self, {
        config: { store: { recoverTabsHistory } },
        startup: { prepareBatch: vi.fn() },
        recoverTab: async (token: RecoveryToken) => {
            recovered.push(token)
            return { type: token.type }
        },
    })
    return { self, recovered }
}

const saved: RecoveryToken[] = [
    { type: 'app:local-tab', savedState: 'local' },
    { type: 'app:split-tab', children: [{ type: 'app:ssh-tab', savedState: 'ssh' }] },
]

afterEach(() => {
    delete window.localStorage.tabsRecovery
})

describe('recovering tabs', () => {
    it('drops saved history when "Restore terminal history" was turned off after it was saved', async () => {
        window.localStorage.tabsRecovery = JSON.stringify(saved)
        const { self, recovered } = service(false)
        expect(await self.recoverTabs()).toHaveLength(2)
        expect(recovered[0].savedState).toBeUndefined()
        expect(recovered[1].children[0].savedState).toBeUndefined()
        expect(recovered[1].children[0].type).toBe('app:ssh-tab')
    })

    it('keeps it when the option is on', async () => {
        window.localStorage.tabsRecovery = JSON.stringify(saved)
        const { self, recovered } = service(true)
        await self.recoverTabs()
        expect(recovered.map(x => x.savedState ?? x.children[0].savedState)).toEqual(['local', 'ssh'])
    })
})
