import { describe, expect, it } from 'vitest'
import { TranslateService } from 'tabby-core'
import { TerminalTabComponent } from './terminalTab.component'

/** A tab with just what `canClose` / `getCurrentProcess` read */
function tab (children: { pid: number, ppid: number, command: string }[], response = 1, confirmTabClose = true) {
    const boxes: any[] = []
    const self = Object.create(TerminalTabComponent.prototype)
    self.session = { getChildProcesses: async () => children }
    self.platform = { showMessageBox: async (options: any) => { boxes.push(options); return { response } } }
    self.translate = new TranslateService()
    self.config = { store: { appearance: { confirmTabClose } } }
    return { self: self as TerminalTabComponent, boxes }
}

describe('local terminal tab close prompt', () => {
    it('closes without asking when the shell has no children', async () => {
        const { self, boxes } = tab([])
        expect(await self.canClose()).toBe(true)
        expect(await self.getCurrentProcess()).toBe(null)
        expect(boxes).toEqual([])
    })

    it('names the running process and honours the answer', async () => {
        const children = [{ pid: 11, ppid: 10, command: 'sleep' }]
        const cancel = tab(children, 1)
        expect(await cancel.self.canClose()).toBe(false)
        expect(cancel.boxes[0].message).toBe('"sleep" is still running. Close?')
        expect(cancel.boxes[0].buttons).toEqual(['Kill', 'Cancel'])
        expect(await cancel.self.getCurrentProcess()).toEqual({ name: 'sleep' })

        // It asked, so "Ask before closing a tab" doesn't ask again
        const kill = tab(children, 0)
        expect(await kill.self.canClose()).toBe('confirmed')
    })

    it('closes with running children without asking when "Ask before closing a tab" is off', async () => {
        const { self, boxes } = tab([{ pid: 11, ppid: 10, command: 'sleep' }], 1, false)
        expect(await self.canClose()).toBe(true)
        expect(boxes).toEqual([])
    })
})
