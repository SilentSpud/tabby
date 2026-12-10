import { describe, expect, it, vi } from 'vitest'
import { TranslateService } from '../ui/i18n'
import type { CLIEvent } from '../api/cli'
import type { ConfirmModalProps, ConfirmModalResult } from '../components/confirmModal.component'
import { LinkConfirmationService } from './linkConfirmation.service'

/**
 * A service whose prompt answers `answer` (button 0 goes ahead, 1 cancels). `prompts` collects
 * the props of every prompt shown.
 */
function linkConfirmation (answer: Partial<ConfirmModalResult> = {}, stored: Record<string, string> = {}) {
    const prompts: ConfirmModalProps[] = []
    const store: any = { linkConfirmations: { ...stored } }
    const config = { store, save: vi.fn() }
    const modals = {
        open: (_component: unknown, props: ConfirmModalProps) => {
            prompts.push(props)
            return { result: Promise.resolve({ response: 1, checkboxChecked: false, ...answer }) }
        },
    }
    const hostWindow = { bringToFront: vi.fn() }
    const notifications = { notice: vi.fn() }
    const service = new LinkConfirmationService(config as any, modals as any, hostWindow as any, notifications as any, new TranslateService())
    return { service, prompts, store, config, hostWindow, notifications }
}

const event = (op: string, fromUrl?: boolean): CLIEvent => ({ argv: { _: [op], fromUrl }, cwd: '/', secondInstance: true })

describe('LinkConfirmationService', () => {
    it('does not ask on the command line, except for run and paste', async () => {
        const { service, prompts } = linkConfirmation({ response: 0 })
        for (const action of ['open', 'quickConnect', 'profile', 'recent'] as const) {
            expect(await service.confirm(event(action), action, 'm', 'OK')).toBe(true)
        }
        expect(prompts).toEqual([])
        expect(await service.confirm(event('run'), 'run', 'Run "ls"?', 'Run')).toBe(true)
        expect(await service.confirm(event('paste'), 'paste', 'Paste "x"?', 'Paste')).toBe(true)
        expect(prompts.map(x => x.message)).toEqual(['Run "ls"?', 'Paste "x"?'])
    })

    it('asks about a link with a "Don\'t ask again" checkbox, after bringing the window up', async () => {
        const { service, prompts, hostWindow, config } = linkConfirmation({ response: 0 })
        expect(await service.confirm(event('profile', true), 'profile', 'Open "x"?', 'Open')).toBe(true)
        expect(prompts[0]).toMatchObject({ message: 'Open "x"?', buttons: ['Open', 'Cancel'], cancelId: 1, checkboxLabel: 'Don\'t ask again' })
        expect(hostWindow.bringToFront).toHaveBeenCalled()
        expect(config.save).not.toHaveBeenCalled()

        const cancelled = linkConfirmation({ response: 1 })
        expect(await cancelled.service.confirm(event('profile', true), 'profile', 'm', 'Open')).toBe(false)
    })

    it('"Don\'t ask again" stores the answer per action', async () => {
        const allowed = linkConfirmation({ response: 0, checkboxChecked: true })
        expect(await allowed.service.confirm(event('open', true), 'open', 'm', 'Open')).toBe(true)
        expect(allowed.store.linkConfirmations).toEqual({ open: 'allow' })
        expect(allowed.config.save).toHaveBeenCalled()
        expect(await allowed.service.confirm(event('open', true), 'open', 'm', 'Open')).toBe(true)
        expect(allowed.prompts).toHaveLength(1)
        // Other actions still ask
        await allowed.service.confirm(event('recent', true), 'recent', 'm', 'Open')
        expect(allowed.prompts).toHaveLength(2)

        const denied = linkConfirmation({ response: 1, checkboxChecked: true })
        expect(await denied.service.confirm(event('quickConnect', true), 'quickConnect', 'm', 'Open')).toBe(false)
        expect(denied.store.linkConfirmations).toEqual({ quickConnect: 'deny' })
    })

    it('blocks a denied action without asking and says so', async () => {
        const { service, prompts, notifications } = linkConfirmation({ response: 0 }, { open: 'deny' })
        expect(await service.confirm(event('open', true), 'open', 'm', 'Open')).toBe(false)
        expect(prompts).toEqual([])
        expect(notifications.notice).toHaveBeenCalledOnce()
    })

    it('always asks before a link runs a command or pastes, without the checkbox', async () => {
        const { service, prompts, store } = linkConfirmation({ response: 0, checkboxChecked: true }, { run: 'allow', paste: 'allow' })
        expect(await service.confirm(event('run', true), 'run', 'm', 'Run')).toBe(true)
        expect(await service.confirm(event('paste', true), 'paste', 'm', 'Paste')).toBe(true)
        expect(prompts).toHaveLength(2)
        expect(prompts.every(x => x.checkboxLabel === undefined)).toBe(true)
        // ...while the command line takes the stored answer
        expect(await service.confirm(event('run'), 'run', 'm', 'Run')).toBe(true)
        expect(prompts).toHaveLength(2)
        expect(store.linkConfirmations).toEqual({ run: 'allow', paste: 'allow' })

        const blocked = linkConfirmation({ response: 0 }, { run: 'deny' })
        expect(await blocked.service.confirm(event('run', true), 'run', 'm', 'Run')).toBe(false)
        expect(blocked.prompts).toEqual([])
    })

    it('treats unknown stored values as "ask"', async () => {
        const { service, prompts } = linkConfirmation({ response: 0 }, { open: 'sure' })
        expect(service.get('open')).toBe('ask')
        await service.confirm(event('open', true), 'open', 'm', 'Open')
        expect(prompts).toHaveLength(1)
    })
})
