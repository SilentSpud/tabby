import { describe, expect, it } from 'vitest'
import { Platform } from 'tabby-core'
import { hotkeyInput, isInputHotkey } from './terminalHotkeys'

describe('hotkeyInput', () => {
    it('types the word motions each platform binds', () => {
        expect(hotkeyInput('previous-word', Platform.Windows)).toBe('\x1b[1;5D')
        expect(hotkeyInput('previous-word', Platform.macOS)).toBe('\x1bb')
        expect(hotkeyInput('next-word', Platform.Linux)).toBe('\x1bf')
        expect(hotkeyInput('delete-next-word', Platform.Windows)).toBe('\x1bd\x1b[3;5~')
    })

    it('types the word motions of the OS Tabby Web runs on', () => {
        expect(hotkeyInput('previous-word', Platform.Web, Platform.Windows)).toBe('\x1b[1;5D')
        expect(hotkeyInput('next-word', Platform.Web, Platform.macOS)).toBe('\x1bf')
        expect(hotkeyInput('delete-next-word', Platform.Web, Platform.Linux)).toBe('\x1bd')
        // The desktop app keeps its own platform's
        expect(hotkeyInput('previous-word', Platform.Linux, Platform.Windows)).toBe('\x1bb')
    })

    it('types nothing where no sequence is known', () => {
        expect(hotkeyInput('previous-word', Platform.Web)).toBeUndefined()
        expect(hotkeyInput('next-word', Platform.Web, Platform.Web)).toBeUndefined()
    })

    it('types the same everywhere for the rest', () => {
        for (const platform of [Platform.Windows, Platform.macOS, Platform.Linux, Platform.Web]) {
            expect(hotkeyInput('delete-line', platform)).toBe('\x1bw')
            expect(hotkeyInput('delete-previous-word', platform)).toBe('\u0017')
            expect(hotkeyInput('insert-new-line', platform)).toBe('\x1b\r')
        }
    })

    it('knows which hotkeys type something', () => {
        expect(isInputHotkey('next-word')).toBe(true)
        expect(isInputHotkey('ctrl-c')).toBe(false)
        expect(isInputHotkey('toString')).toBe(false)
        expect(hotkeyInput('scroll-up', Platform.Linux)).toBeUndefined()
    })
})
