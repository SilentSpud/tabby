import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { toTauriAccelerator } from '../src/globalHotkey'

describe('toTauriAccelerator', () => {
    it('maps modifiers and letters', () => {
        assert.equal(toTauriAccelerator('Ctrl-Space'), 'Control+Space')
        assert.equal(toTauriAccelerator('⌘-N'), 'Super+N')
        assert.equal(toTauriAccelerator('Ctrl-Shift-⌥-a'), 'Control+Shift+Alt+A')
        assert.equal(toTauriAccelerator('Meta-F12'), 'Super+F12')
    })

    it('maps punctuation keys to key codes', () => {
        assert.equal(toTauriAccelerator('Ctrl-Backquote'), 'Control+Backquote')
        assert.equal(toTauriAccelerator('Ctrl-`'), 'Control+Backquote')
        assert.equal(toTauriAccelerator('Ctrl--'), 'Control+Minus')
        assert.equal(toTauriAccelerator('Alt-.'), 'Alt+Period')
    })

    it('rejects invalid keystrokes', () => {
        assert.throws(() => toTauriAccelerator(''))
        assert.throws(() => toTauriAccelerator('Hyper-X'))
    })
})
