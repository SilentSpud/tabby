import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LoginScriptProcessor } from '../src/middleware/loginScriptProcessing.ts'

function setup (scripts: any[]) {
    const logged: unknown[][] = []
    const log = (...args: unknown[]) => logged.push(args)
    const logger = { debug: log, info: log, warn: log, error: log, log } as any
    const processor = new LoginScriptProcessor(logger, { scripts })
    const sent: string[] = []
    const terminal: string[] = []
    processor.outputToSession$.subscribe(x => sent.push(Buffer.from(x).toString()))
    processor.outputToTerminal$.subscribe(x => terminal.push(Buffer.from(x).toString()))
    return { processor, sent, terminal, logged, feed: (s: string) => processor.feedFromSession(Buffer.from(s)) }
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

    it('logs script positions, never their contents', () => {
        const { processor, feed, sent, logged } = setup([
            { expect: '', send: 'secret-a' },
            { expect: 'secret-b', send: 'secret-c', optional: true },
            { expect: 'login:', send: 'secret-d' },
        ])
        processor.executeUnconditionalScripts()
        feed('login: ')
        assert.deepEqual(sent, ['secret-a\n', 'secret-d\n'])
        assert.deepEqual(logged, [
            ['Executing script #1'],
            ['Skipping optional script #2'],
            ['Executing script #3'],
        ])
    })

    it('decodes escapes, with hex letters in either case', () => {
        const { processor, feed, sent } = setup([{ expect: '\\x3E', send: '\\x1b[A\\u00e9\\u00E9' }])
        feed('>')
        assert.deepEqual(sent, ['\x1b[Aéé\n'])
        assert.equal(processor.unescape('\\x41\\u0042\\t\\e\\q'), 'AB\t\x1bq')
        assert.equal(processor.unescape('\\x1'), 'x1', 'too few digits')
    })

    it('does not decode after an escaped backslash', () => {
        const { processor } = setup([])
        assert.equal(processor.unescape('\\\\x1b'), '\\x1b')
        assert.equal(processor.unescape('\\x5cn'), '\\n')
    })
})
