import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { guessWindowsCWD } from '../src/windowsCWD'

describe('guessWindowsCWD', () => {
    it('takes absolute paths from a prompt', () => {
        assert.equal(guessWindowsCWD('PS D:\\> '), 'D:\\')
        assert.equal(guessWindowsCWD('C:\\Users\\x>'), 'C:\\Users\\x')
        assert.equal(guessWindowsCWD('D:/work '), 'D:/work')
    })

    it('ignores drive-relative matches from program output', () => {
        assert.equal(guessWindowsCWD('Learn more: https://example.com'), null)
        assert.equal(guessWindowsCWD('e: '), null)
        assert.equal(guessWindowsCWD('no path here'), null)
    })
})
