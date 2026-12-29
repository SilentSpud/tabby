import { describe, expect, it, vi } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import * as yaml from 'js-yaml'
import defaultsYaml from './configDefaults.yaml?raw'
import { canCloseTabs, type TabCloseContext } from './tabClose'
import { AppService } from './services/app.service'
import { Platform } from './api/hostApp'
import { TranslateService } from './ui/i18n'
import { Version } from './reactive'

describe('canCloseTabs', () => {
    it('shares one choice across a split, and only within one close', async () => {
        let prompts = 0
        const remote = {
            async canClose (context?: TabCloseContext) {
                expect(context).toBeDefined()
                if (!context!.disconnectAll) {
                    prompts++
                    context!.disconnectAll = true
                }
                return true
            },
        }
        const split = { canClose: (context?: TabCloseContext) => canCloseTabs([remote, remote], context) }

        expect(await canCloseTabs([split, remote])).toBe(true)
        expect(prompts).toBe(1)
        expect(await canCloseTabs([split])).toBe(true)
        expect(prompts).toBe(2)
    })

    it('asks one tab at a time', async () => {
        let open = 0
        let overlapped = false
        const tab = {
            async canClose () {
                overlapped ||= open > 0
                open++
                await new Promise(resolve => setTimeout(resolve, 1))
                open--
                return true
            },
        }
        expect(await canCloseTabs([tab, tab, tab])).toBe(true)
        expect(overlapped).toBe(false)
    })

    it('stops at a veto, even after "Disconnect all"', async () => {
        const skipped = { canClose: vi.fn(async () => true) }
        expect(await canCloseTabs([{ canClose: async () => false }, skipped], { disconnectAll: true })).toBe(false)
        expect(skipped.canClose).not.toHaveBeenCalled()
    })

    it('gives a lone tab no context, so it keeps its two-button prompt', async () => {
        const tab = { canClose: vi.fn(async () => true) }
        expect(await canCloseTabs([tab])).toBe(true)
        expect(tab.canClose).toHaveBeenCalledWith(undefined)
    })
})

/** An AppService with just what `closeWindow` touches (the constructor needs the whole app) */
function app (confirmClose: boolean, response: number, platform = Platform.Linux) {
    const self = Object.create(AppService.prototype) as AppService
    const boxes: any[] = []
    const hostWindow = { close: vi.fn(), hideToTray: vi.fn(async () => false), bringToFront: vi.fn() }
    Object.assign(self, {
        _tabs: [],
        version: new Version('app-close-test'),
        closeConfirmationOpen: false,
        config: { store: { confirmClose } },
        hostApp: { platform },
        hostWindow,
        tabRecovery: { saveTabs: vi.fn(async () => undefined), enabled: true },
        translate: new TranslateService(),
        platform: {
            showMessageBox: async (options: any) => {
                boxes.push(options)
                await new Promise(resolve => setTimeout(resolve, 1))
                return { response }
            },
        },
    })
    return { self, boxes, hostWindow }
}

describe('window close confirmation', () => {
    it('is off by default', () => {
        expect((yaml.load(defaultsYaml) as any).confirmClose).toBe(false)
    })

    it('closes without asking when off, and on Tabby Web', async () => {
        for (const { self, boxes, hostWindow } of [app(false, 1), app(true, 1, Platform.Web)]) {
            await self.closeWindow()
            expect(boxes).toEqual([])
            expect(hostWindow.close).toHaveBeenCalled()
        }
    })

    it('asks when on and honours the answer', async () => {
        const cancel = app(true, 1)
        await cancel.self.closeWindow()
        expect(cancel.boxes.map(x => x.buttons)).toEqual([['Close', 'Cancel']])
        expect(cancel.hostWindow.close).not.toHaveBeenCalled()

        const close = app(true, 0)
        await close.self.closeWindow()
        expect(close.hostWindow.close).toHaveBeenCalled()
    })

    it('does not stack a second dialog on a repeated close request', async () => {
        const { self, boxes, hostWindow } = app(true, 0)
        await Promise.all([self.closeWindow(), self.closeWindow()])
        expect(boxes).toHaveLength(1)
        expect(hostWindow.close).toHaveBeenCalledTimes(1)
    })
})
