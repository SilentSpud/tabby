import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeServerText } from '../src/serverText.ts'

test('keeps printable text, line feeds and tabs', () => {
    const text = 'Welcome to host\n\tAuthorized use only. Grüße, 日本語 ✓\n'
    assert.equal(sanitizeServerText(text), text)
})

test('turns CRLF into LF and escapes a lone CR', () => {
    assert.equal(sanitizeServerText('line 1\r\nline 2\r\n'), 'line 1\nline 2\n')
    assert.equal(sanitizeServerText('real text\rfake text'), 'real text\\015fake text')
})

test('shows escape sequences as text instead of passing them through', () => {
    assert.equal(sanitizeServerText('\x1b[2J\x1b[31mred'), '\\033[2J\\033[31mred')
    // OSC 52 (set clipboard) and OSC 0 (window title) terminated by BEL
    assert.equal(sanitizeServerText('\x1b]52;c;ZWNobyBoaQ==\x07'), '\\033]52;c;ZWNobyBoaQ==\\007')
    assert.equal(sanitizeServerText('\x1b]0;title\x1b\\'), '\\033]0;title\\033\\')
})

test('escapes the other C0 controls, DEL and C1 controls', () => {
    assert.equal(sanitizeServerText('a\x00b\x08c\x0bd\x0ce\x7ff'), 'a\\000b\\010c\\013d\\014e\\177f')
    // 8-bit CSI and OSC
    assert.equal(sanitizeServerText('\x9b2J\x9d0;t\x9c'), '\\2332J\\2350;t\\234')
    // U+00A0 and up are printable
    assert.equal(sanitizeServerText('\xa0\xe9'), '\xa0\xe9')
})

test('is idempotent', () => {
    const once = sanitizeServerText('\x1b[1mhi\r\x9b')
    assert.equal(sanitizeServerText(once), once)
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(once, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
})
