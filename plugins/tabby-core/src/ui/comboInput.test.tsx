import { afterEach, describe, expect, it } from 'vitest'
import { createSignal } from 'solid-js'
import { ComboInput } from './comboInput'
import { Mounted, mount, settle } from './test-utils'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

function press (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

describe('ComboInput', () => {
    it('takes any typed value and picks common ones from its menu', async () => {
        const [value, setValue] = createSignal('xterm')
        mounted = mount(() => <ComboInput aria-label='Term' toggleLabel='Common' value={value()} onChange={setValue}
            options={['xterm', { value: 'vt100', description: 'old' }]} />)
        await settle()
        const input = document.querySelector<HTMLInputElement>('input[aria-label=Term]')!
        input.value = 'my-term'
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await settle()
        expect(value()).toBe('my-term')

        press(document.querySelector('[aria-label=Common]')!)
        await settle(10)
        const item = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(e => e.textContent?.startsWith('vt100'))!
        expect(item).toHaveTextContent('old')
        press(item)
        await settle(10)
        expect(value()).toBe('vt100')
        expect(input.value).toBe('vt100')
    })
})
