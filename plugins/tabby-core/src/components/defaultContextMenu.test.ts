import { describe, expect, it, vi } from 'vitest'
import { buildDefaultContextMenu, installDefaultContextMenu } from './defaultContextMenu'

const platform = () => ({ setClipboard: vi.fn(), readClipboard: vi.fn(async () => 'pasted'), popupContextMenu: vi.fn() }) as any
const t = (key: string) => key
const at = (target: Element) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: target })
    return event
}

describe('default context menu', () => {
    it('offers edit commands in a text field and cuts the selection', () => {
        const input = document.createElement('input')
        document.body.append(input)
        input.value = 'hello world'
        input.setSelectionRange(0, 6)
        const p = platform()
        const menu = buildDefaultContextMenu(at(input), p, t)
        expect(menu.map(x => x.label)).toEqual(['Cut', 'Copy', 'Paste', undefined, 'Select all'])
        menu[0].click!()
        expect(p.setClipboard).toHaveBeenCalledWith({ text: 'hello ' })
        expect(input.value).toBe('world')
        input.remove()
    })

    it('never copies out of a password field', () => {
        const input = document.createElement('input')
        input.type = 'password'
        input.value = 'secret'
        input.select()
        const menu = buildDefaultContextMenu(at(input), platform(), t)
        expect(menu.filter(x => x.enabled === false).map(x => x.label)).toEqual(['Cut', 'Copy'])
    })

    it('suppresses the browser menu where nothing is offered and leaves handled events alone', () => {
        const p = platform()
        const uninstall = installDefaultContextMenu(p, t)
        const plain = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
        document.body.dispatchEvent(plain)
        expect(plain.defaultPrevented).toBe(true)
        expect(p.popupContextMenu).not.toHaveBeenCalled()

        const handled = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
        handled.preventDefault()
        document.body.dispatchEvent(handled)
        expect(p.popupContextMenu).not.toHaveBeenCalled()
        uninstall()
    })
})
