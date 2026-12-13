import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bracketPaste } from '../src/helpers.ts'

describe('bracketPaste', () => {
    it('wraps text in bracketed-paste markers', () => {
        assert.equal(bracketPaste('ls -la'), '\x1b[200~ls -la\x1b[201~')
        assert.equal(bracketPaste(''), '\x1b[200~\x1b[201~')
    })

    it('removes an embedded end marker so the paste cannot break out', () => {
        assert.equal(bracketPaste('echo hi\x1b[201~rm -rf ~\r'), '\x1b[200~echo hirm -rf ~\r\x1b[201~')
        assert.equal(bracketPaste('\x1b[200~x\x1b[201~'), '\x1b[200~x\x1b[201~')
    })

    it('removes the 8-bit CSI form', () => {
        assert.equal(bracketPaste('a\x9b201~b'), '\x1b[200~ab\x1b[201~')
    })

    it('removes markers that only appear once nested ones are gone', () => {
        assert.equal(bracketPaste('a\x1b[20\x1b[201~1~b'), '\x1b[200~ab\x1b[201~')
    })

    it('keeps other escape sequences and text intact', () => {
        assert.equal(bracketPaste('\x1b[31mred\x1b[0m\tx\rпривет'), '\x1b[200~\x1b[31mred\x1b[0m\tx\rпривет\x1b[201~')
    })
})
