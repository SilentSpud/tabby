import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeCLIEvent, parseCommandLine, parseTabbyArgs, parseTabbyURL } from '../src/cli'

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
        assert.deepEqual(parseTabbyURL('tabby://profile?profileName=Foo%20Bar', '/'), { _: ['profile'], profileName: 'Foo Bar', fromUrl: true })
        assert.deepEqual(parseTabbyURL('tabby://run?command=ls%20-la%20%22a%20b%22', '/'), { _: ['run'], command: ['ls', '-la', 'a b'], fromUrl: true })
        assert.deepEqual(parseTabbyURL('tabby://quickconnect?providerId=ssh&query=h', '/'), { _: ['quickConnect'], providerId: 'ssh', query: 'h', fromUrl: true })
        assert.equal(parseTabbyURL('tabby://open', '/cwd')!.directory, '/cwd')
        assert.equal(parseTabbyURL('tabby://paste?text=x&escape=true', '/')!.escape, true)
        assert.equal(parseTabbyURL('tabby://nope', '/'), null)
        assert.equal(parseTabbyURL('https://x', '/'), null)
    })

    it('marks URLs, and a link cannot unmark itself', () => {
        // Every command a link can run is confirmed on fromUrl (LinkConfirmationService)
        for (const url of ['tabby://open?directory=/x', 'tabby://run?command=ls', 'tabby://profile?profileName=A', 'tabby://recent?profileNumber=0', 'tabby://paste?text=x', 'tabby://quickConnect?providerId=ssh&query=h']) {
            assert.equal(parseTabbyURL(url, '/')!.fromUrl, true, url)
        }
        assert.equal(parseTabbyURL('tabby://open?fromUrl=false', '/')!.fromUrl, true)
        assert.equal(parseTabbyArgs(['open', '/x'], '/').fromUrl, undefined)
    })

    it('prefers a URL argument in a full command line', () => {
        assert.deepEqual(parseCommandLine(['/usr/bin/tabby', 'tabby://profile?profileName=A'], '/'), { _: ['profile'], profileName: 'A', fromUrl: true })
        assert.equal(parseCommandLine(['/usr/bin/tabby', 'open', '/x'], '/')!.directory, '/x')
    })
})

describe('normalizeCLIEvent', () => {
    it('passes through argv the app shell already parsed (cli event, app_ready)', () => {
        // Payload of src-tauri `CliEvent` for `tabby open /tmp` started from /home/me
        const event = normalizeCLIEvent({ argv: { _: ['open'], $0: 'tabby', directory: '/tmp' }, cwd: '/home/me', secondInstance: true }, '/', false)
        assert.deepEqual(event, { argv: { _: ['open'], $0: 'tabby', directory: '/tmp' }, cwd: '/home/me', secondInstance: true })
    })

    it('parses a raw command line, URLs included', () => {
        const event = normalizeCLIEvent({ argv: ['/usr/bin/tabby', 'run', 'htop'], cwd: '/srv' }, '/', true)!
        assert.deepEqual(event.argv.command, ['htop'])
        assert.equal(event.cwd, '/srv')
        assert.equal(event.secondInstance, true)
        const url = normalizeCLIEvent({ argv: ['/usr/bin/tabby', 'tabby://profile?profileName=X'] }, '/home', false)!
        assert.deepEqual(url.argv, { _: ['profile'], profileName: 'X', fromUrl: true })
        assert.equal(url.cwd, '/home')
    })

    it('ignores empty and unknown events', () => {
        assert.equal(normalizeCLIEvent(null, '/', false), null)
        assert.equal(normalizeCLIEvent({ argv: ['/usr/bin/tabby', 'tabby://nope'] }, '/', true), null)
        assert.equal(normalizeCLIEvent({ argv: {} as any }, '/', true), null)
    })
})
