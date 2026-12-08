import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cliMatchesToArgv, parseCommandLine, parseTabbyArgs, parseTabbyURL } from '../src/cli'

describe('parseTabbyArgs', () => {
    it('parses the Tabby subcommands like yargs did', () => {
        assert.deepEqual(parseTabbyArgs(['open', '/srv'], '/home'), { _: ['open'], directory: '/srv', debug: false, d: false, hidden: false })
        assert.equal(parseTabbyArgs(['open'], '/home').directory, '/home')
        assert.deepEqual(parseTabbyArgs(['run', 'ls', '-la', '/'], '/').command, ['ls', '-la', '/'])
        assert.deepEqual(parseTabbyArgs(['/k', 'dir'], '/')._, ['run'])
        assert.equal(parseTabbyArgs(['profile', 'My SSH'], '/').profileName, 'My SSH')
        const paste = parseTabbyArgs(['paste', '-e', 'a b'], '/')
        assert.equal(paste.text, 'a b')
        assert.equal(paste.escape, true)
        assert.equal(paste.e, true)
        assert.equal(parseTabbyArgs(['paste', 'x'], '/').escape, false)
        const recent = parseTabbyArgs(['recent', '2'], '/')
        assert.equal(recent.index, 2)
        assert.equal(recent.profileNumber, 2)
        const qc = parseTabbyArgs(['quickConnect', 'ssh', 'user@host:2222'], '/')
        assert.deepEqual([qc._[0], qc.providerId, qc.query], ['quickConnect', 'ssh', 'user@host:2222'])
    })

    it('parses global flags', () => {
        const argv = parseTabbyArgs(['--debug', '--hidden'], '/')
        assert.deepEqual(argv._, [])
        assert.equal(argv.debug, true)
        assert.equal(argv.hidden, true)
        assert.equal(parseTabbyArgs(['-d', 'open', 'x'], '/').debug, true)
        assert.equal(parseTabbyArgs(['--no-debug'], '/').debug, false)
    })
})

describe('parseTabbyURL', () => {
    it('parses tabby:// URLs', () => {
        assert.deepEqual(parseTabbyURL('tabby://profile?profileName=Foo%20Bar', '/'), { _: ['profile'], profileName: 'Foo Bar' })
        assert.deepEqual(parseTabbyURL('tabby://run?command=ls%20-la%20%22a%20b%22', '/'), { _: ['run'], command: ['ls', '-la', 'a b'] })
        assert.deepEqual(parseTabbyURL('tabby://quickconnect?providerId=ssh&query=h', '/'), { _: ['quickConnect'], providerId: 'ssh', query: 'h' })
        assert.equal(parseTabbyURL('tabby://open', '/cwd')!.directory, '/cwd')
        assert.equal(parseTabbyURL('tabby://paste?text=x&escape=true', '/')!.escape, true)
        assert.equal(parseTabbyURL('tabby://nope', '/'), null)
        assert.equal(parseTabbyURL('https://x', '/'), null)
    })

    it('prefers a URL argument in a full command line', () => {
        assert.deepEqual(parseCommandLine(['/usr/bin/tabby', 'tabby://profile?profileName=A'], '/'), { _: ['profile'], profileName: 'A' })
        assert.equal(parseCommandLine(['/usr/bin/tabby', 'open', '/x'], '/')!.directory, '/x')
    })
})

describe('cliMatchesToArgv', () => {
    it('converts tauri-plugin-cli matches', () => {
        const argv = cliMatchesToArgv({
            args: { debug: { value: true, occurrences: 1 }, hidden: { value: false, occurrences: 0 } },
            subcommand: { name: 'run', matches: { args: { command: { value: ['vim', '-R', 'f'], occurrences: 3 } }, subcommand: null } },
        }, '/')
        assert.deepEqual(argv._, ['run'])
        assert.deepEqual(argv.command, ['vim', '-R', 'f'])
        assert.equal(argv.debug, true)

        const paste = cliMatchesToArgv({
            args: {},
            subcommand: { name: 'paste', matches: { args: { text: { value: 'hi', occurrences: 1 }, escape: { value: true, occurrences: 1 } }, subcommand: null } },
        }, '/')
        assert.equal(paste.text, 'hi')
        assert.equal(paste.escape, true)

        assert.deepEqual(cliMatchesToArgv({ args: {}, subcommand: null }, '/')._, [])
        assert.deepEqual(cliMatchesToArgv({ args: { url: { value: 'tabby://profile?profileName=X', occurrences: 1 } }, subcommand: null }, '/'), { _: ['profile'], profileName: 'X' })
    })
})
