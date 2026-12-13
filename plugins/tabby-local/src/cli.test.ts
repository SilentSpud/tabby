import { describe, expect, it, vi } from 'vitest'
import { hostPath, LinkConfirmationService, TranslateService, type CLIEvent } from 'tabby-core'
import { TerminalCLIHandler } from './cli'

/**
 * A handler with just what `open` and `run` read; `response` answers the confirmation (0 goes
 * ahead, 1 cancels), `checkbox` is "Don't ask again"
 */
function handler (response: number, checkbox = false) {
    const prompts: any[] = []
    const self = Object.create(TerminalCLIHandler.prototype)
    const config = { store: { linkConfirmations: {} as Record<string, string> }, save: vi.fn() }
    const modals = { open: (_c: unknown, props: any) => { prompts.push(props); return { result: Promise.resolve({ response, checkboxChecked: checkbox }) } } }
    self.translate = new TranslateService()
    self.linkConfirmation = new LinkConfirmationService(config as any, modals as any, { bringToFront: vi.fn() } as any, { notice: vi.fn() } as any, self.translate)
    self.backend = { fs: { stat: async () => ({ isDirectory: true }) } }
    const openTab = vi.fn()
    self.terminal = { openTab }
    self.hostWindow = { bringToFront: vi.fn() }
    return { self: self as TerminalCLIHandler, prompts, openTab, config }
}

// `open` resolves against `cwd` with the host's path rules
const repo = hostPath.resolve('/', '/srv/repo')
const open = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['open'], directory: '/srv/repo', fromUrl }, cwd: '/', secondInstance: true })
const run = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['run'], command: ['ls', '-la'], fromUrl }, cwd: '/', secondInstance: true })

describe('local CLI handler, open', () => {
    it('opens a directory from the command line without asking', async () => {
        const { self, prompts, openTab } = handler(1)
        expect(await self.handle(open())).toBe(true)
        expect(prompts).toEqual([])
        expect(openTab).toHaveBeenCalledWith(undefined, repo)
    })

    it('asks before opening a directory a tabby:// link names', async () => {
        const cancelled = handler(1)
        expect(await cancelled.self.handle(open(true))).toBe(true)
        expect(cancelled.prompts[0].message).toBe(`A tabby:// link wants to open "${repo}". Continue?`)
        expect(cancelled.prompts[0].checkboxLabel).toBe('Don\'t ask again')
        expect(cancelled.openTab).not.toHaveBeenCalled()

        const accepted = handler(0)
        await accepted.self.handle(open(true))
        expect(accepted.openTab).toHaveBeenCalledWith(undefined, repo)
    })

    it('stops asking after "Don\'t ask again"', async () => {
        const { self, prompts, openTab, config } = handler(0, true)
        await self.handle(open(true))
        await self.handle(open(true))
        expect(prompts).toHaveLength(1)
        expect(openTab).toHaveBeenCalledTimes(2)
        expect(config.store.linkConfirmations).toEqual({ open: 'allow' })
    })
})

describe('local CLI handler, run', () => {
    it('asks on the command line too, and "Don\'t ask again" applies to it', async () => {
        const { self, prompts, openTab, config } = handler(0, true)
        await self.handle(run())
        expect(prompts[0]).toMatchObject({ message: 'Run "ls -la"?', checkboxLabel: 'Don\'t ask again' })
        expect(openTab).toHaveBeenCalledOnce()
        expect(config.store.linkConfirmations).toEqual({ run: 'allow' })
        await self.handle(run())
        expect(prompts).toHaveLength(1)
    })

    it('always asks before a tabby:// link runs a command', async () => {
        const { self, prompts, openTab, config } = handler(0, true)
        config.store.linkConfirmations.run = 'allow'
        await self.handle(run(true))
        expect(prompts).toHaveLength(1)
        expect(prompts[0].checkboxLabel).toBeUndefined()
        expect(openTab).toHaveBeenCalledOnce()

        const cancelled = handler(1)
        await cancelled.self.handle(run(true))
        expect(cancelled.openTab).not.toHaveBeenCalled()
    })
})
