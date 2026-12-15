import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PromptLineMatcher } from '../../tabby-terminal/src/promptLine'
import { matchSudoPrompt } from '../src/promptMatcher'

const sudoPrompts = () => new PromptLineMatcher(matchSudoPrompt)

for (const [prompt, username] of [
    ['[sudo] password for test: ', 'test'],
    ['[sudo] Mot de passe de élève : ', 'élève'],
    ['[sudo] 用户 的密码：', '用户'],
    ['[sudo: authenticate] Password: ', ''],
]) {
    test(`recognizes every byte split of ${prompt}`, () => {
        const data = Buffer.from(prompt.trimEnd())
        for (let split = 1; split < data.length; split++) {
            const matcher = sudoPrompts()
            assert.equal(matcher.push(data.subarray(0, split)), null)
            assert.equal(matcher.push(data.subarray(split)), username)
        }
    })
}

test('recognizes one-byte fragments and does not rematch trailing whitespace', () => {
    const matcher = sudoPrompts(), matches: string[] = []
    for (const byte of Buffer.from('[sudo] password for test: ')) {
        const result = matcher.push(Buffer.from([byte]))
        if (result !== null) {
            matches.push(result)
        }
    }
    assert.deepEqual(matches, ['test'])
    assert.equal(matcher.push(Buffer.from('   ')), null)
})

test('a prompt on the cursor line fires, even with escape sequences around it', () => {
    assert.equal(sudoPrompts().push(Buffer.from('$ sudo ls\r\n\x1b[?2004l\r[sudo] password for test: ')), 'test')
    assert.equal(sudoPrompts().push(Buffer.from('\x1b[1m[sudo] password for test:\x1b[0m ')), 'test')
})

test('only matches the current line and resets on carriage return', () => {
    const matcher = sudoPrompts()
    assert.equal(matcher.push(Buffer.from('[sudo] password for old: \nnormal output')), null)
    assert.equal(matcher.push(Buffer.from('\r[sudo] password for new: ')), 'new')
})

test('prompt text earlier in the scrollback does not fire', () => {
    const matcher = sudoPrompts()
    assert.equal(matcher.push(Buffer.from('$ cat log\r\n[sudo] password for test: \r\n')), null)
    assert.equal(matcher.push(Buffer.from('$ ')), null)
})

test('prompt text on the alternate screen does not fire', () => {
    const matcher = sudoPrompts()
    assert.equal(matcher.push(Buffer.from('\x1b[?1049h\x1b[H[sudo] password for test: ')), null)
    assert.equal(matcher.push(Buffer.from('\x1b[?1049l\r\n[sudo] password for test: ')), 'test')
})

test('with the alternate screen allowed, a prompt placed by cursor moves fires once', () => {
    let allowed = false
    const matcher = new PromptLineMatcher(matchSudoPrompt, () => allowed)
    assert.equal(matcher.push(Buffer.from('\x1b[?1049h\x1b[5;1H[sudo] password for test: ')), null)
    allowed = true
    matcher.reset()
    assert.equal(matcher.push(Buffer.from('\x1b[5;1H[sudo] password for test: ')), 'test')
    assert.equal(matcher.push(Buffer.from('\x1b[24;1Hstatus\x1b[5;27H')), null)
    assert.equal(matcher.push(Buffer.from('\x1b[5;1H[sudo] password for test: ')), null)
    // text before a move to another line is not on the cursor line
    matcher.reset()
    assert.equal(matcher.push(Buffer.from('[sudo] password for test: \x1b[6;1H')), null)
    matcher.reset()
    assert.equal(matcher.push(Buffer.from('\x1b[5;1H' + 'x'.repeat(2000) + '[sudo] password for test: ')), null)
})

test('a repeat prompt after a wrong password fires again', () => {
    const matcher = sudoPrompts()
    assert.equal(matcher.push(Buffer.from('[sudo] password for test: ')), 'test')
    matcher.reset() // the password typed
    assert.equal(matcher.push(Buffer.from('\r\n')), null)
    assert.equal(matcher.push(Buffer.from('Sorry, try again.\r\n[sudo] password for test: ')), 'test')
})

test('bounds long lines and recovers at the next newline', () => {
    const matcher = sudoPrompts()
    matcher.push(Buffer.alloc(1024 * 1024, 120))
    assert.equal(matcher.push(Buffer.from('[sudo] password for test: ')), null)
    assert.equal(matcher.push(Buffer.from('\n[sudo] password for test: ')), 'test')
})

test('input reset prevents a partial prompt from spanning an interaction', () => {
    const matcher = sudoPrompts()
    matcher.push(Buffer.from('[sudo] password for '))
    matcher.reset()
    assert.equal(matcher.push(Buffer.from('test: ')), null)
})
