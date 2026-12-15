import { afterEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { disablePrinting, isPrintShortcut } from './noPrint'

// jsdom has none; xterm reads it for the pixel ratio
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener () {}, removeEventListener () {}, addListener () {}, removeListener () {} })) as any

const cleanup: (() => void)[] = []
afterEach(() => {
    cleanup.splice(0).reverse().forEach(f => f())
})

function install () {
    cleanup.push(disablePrinting())
}

function keydown (target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
}

describe('isPrintShortcut', () => {
    it('matches Ctrl/Cmd+P with or without Shift', () => {
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true }))).toBe(true)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))).toBe(true)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true }))).toBe(true)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'π', code: 'KeyP', metaKey: true, altKey: true }))).toBe(true)
    })

    it('goes by the character on Latin layouts and by position on others', () => {
        // Dvorak: P sits on KeyR, and KeyP types L
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'p', code: 'KeyR', ctrlKey: true }))).toBe(true)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'l', code: 'KeyP', ctrlKey: true }))).toBe(false)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'з', code: 'KeyP', ctrlKey: true }))).toBe(true)
    })

    it('leaves plain P, other keys and AltGr alone', () => {
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP' }))).toBe(false)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', shiftKey: true }))).toBe(false)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true }))).toBe(false)
        expect(isPrintShortcut(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, altKey: true }))).toBe(false)
    })
})

describe('disablePrinting', () => {
    it('turns print() into a no-op and restores it on dispose', () => {
        const original = vi.fn()
        window.print = original
        const dispose = disablePrinting()
        window.print()
        expect(original).not.toHaveBeenCalled()
        dispose()
        expect(window.print).toBe(original)
    })

    it('cancels Ctrl+P and Ctrl+Shift+P but still delivers them', () => {
        install()
        const input = document.createElement('input')
        document.body.append(input)
        cleanup.push(() => input.remove())
        const onTarget = vi.fn()
        const onDocument = vi.fn()
        input.addEventListener('keydown', onTarget)
        document.addEventListener('keydown', onDocument)
        cleanup.push(() => document.removeEventListener('keydown', onDocument))

        expect(keydown(input, { key: 'p', code: 'KeyP', ctrlKey: true }).defaultPrevented).toBe(true)
        expect(keydown(input, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
        expect(onTarget).toHaveBeenCalledTimes(2)
        expect(onDocument).toHaveBeenCalledTimes(2)
    })

    it('leaves other keys untouched', () => {
        install()
        for (const init of [
            { key: 'p', code: 'KeyP' },
            { key: 'c', code: 'KeyC', ctrlKey: true },
            { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true },
            { key: 'r', code: 'KeyR', ctrlKey: true },
        ]) {
            expect(keydown(document.body, init).defaultPrevented).toBe(false)
        }
    })

    it('still lets a terminal send Ctrl+P to the shell', () => {
        install()
        const element = document.createElement('div')
        document.body.append(element)
        const xterm = new Terminal()
        xterm.open(element)
        cleanup.push(() => {
            xterm.dispose()
            element.remove()
        })
        const data: string[] = []
        xterm.onData(d => data.push(d))

        keydown(xterm.textarea!, { key: 'p', code: 'KeyP', keyCode: 80, ctrlKey: true } as KeyboardEventInit)
        expect(data).toEqual(['\x10'])
    })
})
