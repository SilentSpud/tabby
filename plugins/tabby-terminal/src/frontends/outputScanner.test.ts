import { describe, expect, it } from 'vitest'
import { OutputScanner } from './outputScanner'

const ESC = '\x1b'
const scanner = () => new OutputScanner({ bracketedPaste: false, alternateScreen: false, mouseTracking: false })

describe('OutputScanner', () => {
    it('counts bells outside strings and reads titles', () => {
        const s = scanner()
        expect(s.feed(`a\x07b${ESC}]0;one\x07${ESC}]2;two${ESC}\\${ESC}]1;icon\x07${ESC}P\x07${ESC}\\`)).toEqual({ bells: 1, title: 'two' })
    })

    it('carries sequences across chunks', () => {
        const s = scanner()
        expect(s.feed(`${ESC}]2;spl`)).toEqual({ bells: 0, title: undefined })
        expect(s.feed(`it\x07${ESC}[?20`)).toEqual({ bells: 0, title: 'split' })
        s.feed('04h')
        expect(s.modes.bracketedPaste).toBe(true)
    })

    it('tracks bracketed paste, the alternate screen and mouse tracking', () => {
        const s = scanner()
        s.feed(`${ESC}[?1049;2004h${ESC}[?1002h${ESC}[?1006h`)
        expect(s.modes).toEqual({ bracketedPaste: true, alternateScreen: true, mouseTracking: true })
        s.feed(`${ESC}[?1000l${ESC}[?1049l`)
        expect(s.modes).toEqual({ bracketedPaste: true, alternateScreen: false, mouseTracking: false })
        s.feed(`${ESC}c`)
        expect(s.modes.bracketedPaste).toBe(false)
    })

    it('notes program status reports, split or not', () => {
        const s = scanner()
        expect(s.feed(`${ESC}]7501;state=working\x07`).programStatus).toBe(true)
        expect(s.feed(`${ESC}]750`).programStatus).toBeUndefined()
        expect(s.feed(`1;?${ESC}\\`).programStatus).toBe(true)
        expect(s.feed(`${ESC}]75010;x\x07`).programStatus).toBeUndefined()
    })

    it('treats C1 controls like their escape forms', () => {
        const s = scanner()
        expect(s.feed('\x9d2;c1\x9c\x9b?2004h')).toEqual({ bells: 0, title: 'c1' })
        expect(s.modes.bracketedPaste).toBe(true)
    })
})
