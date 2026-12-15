import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { UnicodeGraphemesAddon } from './unicode-graphemes/UnicodeGraphemesAddon'

function cursorAfter (term: Terminal, text: string): Promise<number> {
    return new Promise(resolve => term.write('\x1b[H\x1b[2J' + text, () => resolve(term.buffer.active.cursorX)))
}

describe('vendored unicode-graphemes addon', () => {
    it('counts a family emoji and a flag as one wide character each', async () => {
        const term = new Terminal({ allowProposedApi: true })
        term.loadAddon(new Unicode11Addon())
        term.loadAddon(new UnicodeGraphemesAddon())
        expect(term.unicode.activeVersion).toBe('15-graphemes')
        expect(await cursorAfter(term, '👨‍👩‍👧')).toBe(2)
        expect(await cursorAfter(term, '🇩🇪')).toBe(2)
        term.unicode.activeVersion = '11'
        expect(await cursorAfter(term, '👨‍👩‍👧')).toBeGreaterThan(2)
        term.dispose()
    })
})
