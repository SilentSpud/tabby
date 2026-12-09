import { describe, expect, it, vi } from 'vitest'
import { TranslateService, type CLIEvent } from 'tabby-core'
import { TerminalCLIHandler } from './cli'

/** A handler with just what `open` reads; `response` answers the confirmation */
function handler (response: number) {
    const boxes: any[] = []
    const self = Object.create(TerminalCLIHandler.prototype)
    self.platform = { showMessageBox: async (options: any) => { boxes.push(options); return { response } } }
    self.translate = new TranslateService()
    self.backend = { fs: { stat: async () => ({ isDirectory: true }) } }
    const openTab = vi.fn()
    self.terminal = { openTab }
    self.hostWindow = { bringToFront: vi.fn() }
    return { self: self as TerminalCLIHandler, boxes, openTab }
}

const open = (fromUrl?: boolean): CLIEvent => ({ argv: { _: ['open'], directory: '/srv/repo', fromUrl }, cwd: '/', secondInstance: true })

describe('local CLI handler, open', () => {
    it('opens a directory from the command line without asking', async () => {
        const { self, boxes, openTab } = handler(1)
        expect(await self.handle(open())).toBe(true)
        expect(boxes).toEqual([])
        expect(openTab).toHaveBeenCalledWith(undefined, '/srv/repo')
    })

    it('asks before opening a directory a tabby:// link names', async () => {
        const cancelled = handler(1)
        expect(await cancelled.self.handle(open(true))).toBe(true)
        expect(cancelled.boxes[0].message).toBe('A tabby:// link wants to open "/srv/repo". Continue?')
        expect(cancelled.openTab).not.toHaveBeenCalled()

        const accepted = handler(0)
        await accepted.self.handle(open(true))
        expect(accepted.openTab).toHaveBeenCalledWith(undefined, '/srv/repo')
    })
})
