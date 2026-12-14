import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModalHost, SelectorService, TranslateService } from 'tabby-core'
import { Mounted, mount, settle, keydown } from '../../tabby-core/src/ui/test-utils'
import { MAX_BAUD_RATE, parseBaudRate, selectBaudRate } from './baudRate'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

/** Opens the baud rate selector in a real modal host */
async function open () {
    mounted = mount(() => <ModalHost />)
    const notifications = { error: vi.fn() }
    const result = selectBaudRate(mounted.injector.get(SelectorService), new TranslateService(), notifications as any)
    await settle(10)
    return { result, notifications }
}

async function typeAndEnter (text: string) {
    const input = document.querySelector<HTMLInputElement>('.selector-modal input')!
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    keydown(input, 'Enter')
    await settle(10)
}

describe('parseBaudRate', () => {
    it('takes positive whole numbers the backend accepts', () => {
        expect(parseBaudRate(' 250000 ')).toBe(250000)
        expect(parseBaudRate('1')).toBe(1)
        expect(parseBaudRate(String(MAX_BAUD_RATE))).toBe(MAX_BAUD_RATE)
        for (const bad of [undefined, '', '0', '-9600', '96.5', '9600 baud', '1e5', '0x10', String(MAX_BAUD_RATE + 1)]) {
            expect(parseBaudRate(bad)).toBeNull()
        }
    })
})

describe('selectBaudRate', () => {
    it('resolves a standard rate picked from the list', async () => {
        const { result } = await open()
        // The deepest element with the text; the click bubbles to the option
        const item = [...document.querySelectorAll<HTMLElement>('.selector-modal *')]
            .find(x => !x.children.length && x.textContent?.includes('115200'))!
        item.click()
        expect(await result).toBe(115200)
    })

    it('offers and resolves a typed custom rate', async () => {
        const { result, notifications } = await open()
        const input = document.querySelector<HTMLInputElement>('.selector-modal input')!
        input.value = '250000'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await settle()
        expect(document.querySelector('.selector-modal')!.textContent).toContain('Use 250000 baud')
        keydown(input, 'Enter')
        expect(await result).toBe(250000)
        expect(notifications.error).not.toHaveBeenCalled()
    })

    it('reports an invalid custom rate and resolves null', async () => {
        const { result, notifications } = await open()
        await typeAndEnter('fast')
        expect(await result).toBeNull()
        expect(notifications.error).toHaveBeenCalledWith('Invalid baud rate: fast')
    })

    it('resolves null when dismissed', async () => {
        const { result } = await open()
        keydown(document.querySelector('.selector-modal input')!, 'Escape')
        expect(await result).toBeNull()
    })
})
