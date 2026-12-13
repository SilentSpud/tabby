import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LoginScriptProcessor } from '../src/middleware/loginScriptProcessing.ts'

const logger = { debug () {}, info () {}, warn () {}, error () {}, log () {} } as any

function setup (scripts: any[]) {
    const processor = new LoginScriptProcessor(logger, { scripts })
    const sent: string[] = []
    const terminal: string[] = []
    processor.outputToSession$.subscribe(x => sent.push(Buffer.from(x).toString()))
    processor.outputToTerminal$.subscribe(x => terminal.push(Buffer.from(x).toString()))
    return { processor, sent, terminal, feed: (s: string) => processor.feedFromSession(Buffer.from(s)) }
}

describe('LoginScriptProcessor', () => {
    it('answers expected output in order, then passes output through', () => {
        const { feed, sent, terminal } = setup([
            { expect: 'login:', send: 'root' },
            { expect: 'pass\\w+:', send: 'secret', isRegex: true },
        ])
        feed('password: ')
        assert.deepEqual(sent, [], 'the second script waits for the first')
        feed('host login: ')
        feed('Password: ')
        feed('password: ')
        assert.deepEqual(sent, ['root\n', 'secret\n'])
        feed('$ ')
        assert.deepEqual(terminal, ['password: ', 'host login: ', 'Password: ', 'password: ', '$ '])
    })

    it('skips optional scripts that do not match', () => {
        const { feed, sent } = setup([
            { expect: 'banner', send: 'x', optional: true },
            { expect: '$', send: 'ls' },
        ])
        feed('welcome $')
        feed('$')
        assert.deepEqual(sent, ['ls\n'])
    })

    it('passes output through with no scripts', () => {
        const { feed, terminal } = setup([])
        feed('héllo')
        assert.deepEqual(terminal, ['héllo'])
    })
})
