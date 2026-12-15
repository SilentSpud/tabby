import { describe, expect, it } from 'vitest'
import { pasteForTarget, preparePaste } from './paste'

const opts = { replaceNewlinesWithSpaces: false, trimWhitespace: false, warnOnMultiline: false }
const target = { alternateScreen: false, trimWhitespace: true, warnMultiline: false, bracketed: false }

describe('preparePaste', () => {
    it('normalises line endings to CR', () => {
        expect(preparePaste('a\r\nb\nc', opts)).toEqual({ data: 'a\rb\rc', multiline: true, warnMultiline: false })
    })

    it('replaces runs of newlines with one space', () => {
        expect(preparePaste('a\r\n\r\nb\n', { ...opts, replaceNewlinesWithSpaces: true }).data).toBe('a b ')
    })

    it('trims a single trailing newline only when it is the only one', () => {
        const trim = { ...opts, trimWhitespace: true }
        expect(preparePaste('ls -la\n', trim)).toEqual({ data: 'ls -la', multiline: false, warnMultiline: false })
        expect(preparePaste('a\nb\n', trim).data).toBe('a\rb\r')
        expect(preparePaste('ls -la\n', opts).data).toBe('ls -la\r')
    })

    it('warns about multiline text only when asked to', () => {
        expect(preparePaste('a\nb', { ...opts, warnOnMultiline: true }).warnMultiline).toBe(true)
        expect(preparePaste('a', { ...opts, warnOnMultiline: true }).warnMultiline).toBe(false)
        expect(preparePaste('a\nb', opts).warnMultiline).toBe(false)
    })
})

describe('pasteForTarget', () => {
    it('trims both ends of a single line', () => {
        expect(pasteForTarget('  ls  ', target)).toBe('ls')
    })

    it('keeps leading whitespace of multiline text', () => {
        expect(pasteForTarget('  a\r  b  \r', target)).toBe('  a\r  b')
    })

    it('leaves the text alone on the alternate screen, after a multiline warning, or with trimming off', () => {
        expect(pasteForTarget(' a ', { ...target, alternateScreen: true })).toBe(' a ')
        expect(pasteForTarget(' a ', { ...target, warnMultiline: true })).toBe(' a ')
        expect(pasteForTarget(' a ', { ...target, trimWhitespace: false })).toBe(' a ')
    })

    it('brackets after trimming and strips embedded bracket markers', () => {
        expect(pasteForTarget(' a\x1b[201~b ', { ...target, bracketed: true })).toBe('\x1b[200~ab\x1b[201~')
    })
})
