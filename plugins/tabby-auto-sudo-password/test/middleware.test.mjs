import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load (file, dependencies) {
    const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true, esModuleInterop: true,
    } }).outputText
    const module = { exports: {} }
    new Function('require', 'module', 'exports', source)(dependencies, module, module.exports)
    return module.exports
}
const middleware = load('../../tabby-terminal/src/api/middleware.ts', name => name === 'tabby-core' ? {} : require(name))
const matcher = load('../src/promptMatcher.ts', require)
const promptLine = load('../../tabby-terminal/src/promptLine.ts', require)
const commandLine = load('../src/commandLine.ts', require)
const target = load('../src/target.ts', require)
const context = load('../src/context.ts', name => {
    if (name === './commandLine') return commandLine
    if (name === './target') return target
    return require(name)
})
const bytes = load('../../tabby-core/src/bytes.ts', require)
const { AutoSudoPasswordMiddleware, SAVE_OFFER_DELAY } = load('../src/decorator.ts', name => {
    if (name === 'tabby-terminal') return { ...middleware, ...promptLine, TerminalDecorator: class {} }
    if (name === 'tabby-ssh' || name === 'tabby-local') return {}
    if (name === './promptMatcher') return matcher
    if (name === './commandLine') return commandLine
    if (name === './context') return context
    if (name === './target') return target
    if (name === './storage') return {}
    if (name === './config') return {}
    if (name === 'tabby-core') return { ...bytes, Injectable: () => value => value }
    return require(name)
})
const { SSHSudoContext, LocalSudoContext } = context

/** A context that trusts every prompt, for the tests of the offer itself */
const trusting = { tracksCommandLines: false, resolve: async user => ({ user: user || 'test', host: 'ssh://h:22' }) }

function storageOf (loadPassword) {
    return { load: target => loadPassword(target), save: async () => undefined }
}

function harness (instance) {
    const io = { terminal: '', sent: '' }
    instance.outputToTerminal$.subscribe(data => { io.terminal += new TextDecoder().decode(data) })
    instance.outputToSession$.subscribe(data => { io.sent += new TextDecoder().decode(data) })
    return io
}

for (const interaction of ['input', 'output', 'close']) {
    test(`does not offer a late password after ${interaction}`, async () => {
        let resolvePassword = () => undefined
        const password = new Promise(resolve => { resolvePassword = resolve })
        const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(() => password))
        let terminal = '', sent = ''
        instance.outputToTerminal$.subscribe(data => { terminal += new TextDecoder().decode(data) })
        instance.outputToSession$.subscribe(data => { sent += new TextDecoder().decode(data) })
        instance.feedFromSession(Buffer.from('[sudo] password for test: '))
        if (interaction === 'input') instance.feedFromTerminal(Buffer.from('x'))
        if (interaction === 'output') instance.feedFromSession(Buffer.from('\r\nnormal prompt'))
        if (interaction === 'close') instance.close()
        resolvePassword('FIXTURE_SECRET')
        await setImmediate()
        instance.feedFromTerminal(Buffer.from([13]))
        assert.doesNotMatch(terminal, /Press Enter|FIXTURE_SECRET/)
        assert.doesNotMatch(sent, /FIXTURE_SECRET/)
        instance.close()
    })
}

test('only the latest prompt lookup can offer a password', async () => {
    const requests = []
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(() => new Promise(resolve => { requests.push(resolve) })))
    let terminal = '', sent = ''
    instance.outputToTerminal$.subscribe(data => { terminal += new TextDecoder().decode(data) })
    instance.outputToSession$.subscribe(data => { sent += new TextDecoder().decode(data) })
    instance.feedFromSession(Buffer.from('[sudo] password for test: '))
    instance.feedFromSession(Buffer.from('\n[sudo] password for test: '))
    await setImmediate()
    requests[0]('OLD_FIXTURE')
    requests[1]('NEW_FIXTURE')
    await setImmediate()
    instance.feedFromTerminal(Buffer.from([13]))
    assert.equal((terminal.match(/Press Enter/g) ?? []).length, 1)
    assert.equal(sent, 'NEW_FIXTURE\n')
    instance.close()
})

test('withdraws the offer when new output makes it stale', async () => {
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => 'FIXTURE_SECRET'))
    let terminal = '', sent = ''
    instance.outputToTerminal$.subscribe(data => { terminal += new TextDecoder().decode(data) })
    instance.outputToSession$.subscribe(data => { sent += new TextDecoder().decode(data) })
    instance.feedFromSession(Buffer.from('[sudo] password for test: '))
    await setImmediate()
    assert.match(terminal, /Press Enter/)
    instance.feedFromSession(Buffer.from('\r\nsudo: timed out reading password\r\n$ '))
    // the hint is erased with backspaces before the new output is shown
    // eslint-disable-next-line no-control-regex -- matches the backspaces that erase the hint
    assert.match(terminal, /Press Enter[^\r]*\x08+ +\x08+\r\nsudo: timed out/)
    instance.feedFromTerminal(Buffer.from([13]))
    assert.equal(sent, '\r')
    instance.close()
})

const sshProfile = { options: { host: 'Web1.example.com', port: 22, user: 'alice' } }

/** SSH passwords as PasswordStorageService keeps them; `exact` must be asked for */
function sshPasswords (entries) {
    return {
        calls: [],
        async loadPassword (profile, user, options) {
            this.calls.push({ host: profile.options.host, user, options })
            return options?.exact ? entries[`${user}@${profile.options.host}`] ?? null : entries[`${user}@`] ?? null
        },
    }
}

/** Types a command line (echoed by the "remote" shell) and submits it */
function run (instance, line, prompt = 'alice@web1:~$ ') {
    instance.feedFromSession(Buffer.from(`\r\n${prompt}`))
    for (const char of line) {
        instance.feedFromTerminal(Buffer.from(char))
        instance.feedFromSession(Buffer.from(char))
    }
    instance.feedFromTerminal(Buffer.from('\r'))
    instance.feedFromSession(Buffer.from('\r\n'))
}

async function promptFor (instance, io, user) {
    io.terminal = ''
    instance.feedFromSession(Buffer.from(`[sudo] password for ${user}: `))
    await setImmediate()
    await setImmediate()
    return /Press Enter/.test(io.terminal)
}

test('SSH: offers the password saved for exactly this user@host after a sudo command', async () => {
    const saved = { 'alice@ssh://web1.example.com:22': 'ALICE_WEB1', 'bob@ssh://web1.example.com:22': 'BOB_WEB1', 'alice@ssh://web2.example.com:22': 'ALICE_WEB2' }
    const lookups = []
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async t => {
        lookups.push(t)
        return saved[`${t.user}@${t.host}`] ?? null
    }))
    const io = harness(instance)
    run(instance, 'sudo -u bob id')
    assert.ok(await promptFor(instance, io, 'bob'))
    instance.feedFromTerminal(Buffer.from([13]))
    assert.equal(io.sent.endsWith('BOB_WEB1\n'), true)
    assert.deepEqual(lookups, [{ user: 'bob', host: 'ssh://web1.example.com:22' }])
    instance.close()
})

test('SSH: never offers after entering a nested ssh session, until it is seen to close', async () => {
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async () => 'ALICE_WEB1'))
    const io = harness(instance)
    run(instance, 'ssh web2')
    run(instance, 'sudo ls', 'alice@web2:~$ ')
    assert.equal(await promptFor(instance, io, 'alice'), false)
    instance.feedFromTerminal(Buffer.from('x\r'))
    // a nested-nested session, then both close
    run(instance, 'ssh -p 2222 web3', 'alice@web2:~$ ')
    instance.feedFromSession(Buffer.from('logout\r\nConnection to web3 closed.\r\n'))
    run(instance, 'sudo ls', 'alice@web2:~$ ')
    assert.equal(await promptFor(instance, io, 'alice'), false)
    instance.feedFromTerminal(Buffer.from('x\r'))
    instance.feedFromSession(Buffer.from('logout\r\nConnection to web2 closed.\r\n'))
    run(instance, 'sudo ls')
    assert.ok(await promptFor(instance, io, 'alice'))
    instance.close()
})

test('SSH: does not offer for remote commands, scripts, or prompts no command line asked for', async () => {
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async () => 'ALICE_WEB1'))
    const io = harness(instance)
    for (const [line, closing] of [
        ['ssh web2 sudo ls', ''],
        ['ssh -t web2 sudo ls', 'Connection to web2 closed.'],
        ['sudo ssh web2', 'Connection to web2 closed.'],
        ['bash -c "ssh web2 sudo ls"', 'Connection to web2 closed.'],
        ['./deploy.sh', ''],
        ['make install', ''],
    ]) {
        run(instance, line)
        assert.equal(await promptFor(instance, io, 'alice'), false, line)
        instance.feedFromTerminal(Buffer.from('\x03'))
        instance.feedFromSession(Buffer.from(`\r\n${closing}\r\n`))
    }
    // none of them left the session nested
    run(instance, 'sudo ls')
    assert.ok(await promptFor(instance, io, 'alice'))
    instance.feedFromTerminal(Buffer.from('\x03'))
    // a container shell has no closing message: the session stays untrusted
    run(instance, 'kubectl exec -it pod -- bash')
    run(instance, 'sudo ls', 'root@pod:/# ')
    assert.equal(await promptFor(instance, io, 'alice'), false)
    instance.close()
})

test('SSH: Enter inside a full-screen program submits no command line', async () => {
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async () => 'ALICE_WEB1'))
    const io = harness(instance)
    run(instance, 'vim notes')
    instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[Hssh web2 && docker run -it x'))
    instance.feedFromTerminal(Buffer.from('\r'))
    instance.feedFromSession(Buffer.from('\x1b[?1049l'))
    run(instance, 'sudo ls')
    assert.ok(await promptFor(instance, io, 'alice'))
    instance.close()
})

test('SSH: a recalled command line is read from the screen', async () => {
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async () => 'ALICE_WEB1'))
    const io = harness(instance)
    instance.feedFromSession(Buffer.from('\r\nalice@web1:~$ '))
    // Up arrow: bash redraws the line with the history entry
    instance.feedFromTerminal(Buffer.from('\x1b[A'))
    instance.feedFromSession(Buffer.from('ssh web2'))
    instance.feedFromTerminal(Buffer.from('\r'))
    instance.feedFromSession(Buffer.from('\r\n'))
    run(instance, 'sudo ls', 'alice@web2:~$ ')
    assert.equal(await promptFor(instance, io, 'alice'), false)
    instance.close()
})

test('SSH: the login password counts only when saved for this exact host, never a host-less one', async () => {
    const passwords = sshPasswords({ 'alice@Web1.example.com': 'LOGIN_PW', 'bob@': 'ANY_HOST_PW' })
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, passwords), storageOf(async () => null))
    const io = harness(instance)
    run(instance, 'sudo ls')
    assert.ok(await promptFor(instance, io, 'alice'))
    instance.feedFromTerminal(Buffer.from([13]))
    assert.ok(io.sent.endsWith('LOGIN_PW\n'))
    run(instance, 'sudo -u bob ls')
    assert.equal(await promptFor(instance, io, 'bob'), false)
    assert.ok(passwords.calls.every(c => c.options?.exact === true))
    instance.close()
})

test('a sudo-rs prompt without a user name is for the SSH login user', async () => {
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({}), () => 'carol'), storageOf(async t => t.user === 'carol' ? 'CAROL' : null))
    const io = harness(instance)
    run(instance, 'sudo ls')
    io.terminal = ''
    instance.feedFromSession(Buffer.from('[sudo: authenticate] Password: '))
    await setImmediate()
    await setImmediate()
    assert.match(io.terminal, /Press Enter/)
    instance.close()
})

function localSession (children) {
    return { getChildProcesses: async () => children }
}
const localBackend = { system: { osInfo: async () => ({ hostname: 'MyLaptop' }), envVars: async () => ({ USER: 'dave' }) } }

test('local: offers only when the shell runs a plain sudo itself', async () => {
    const cases = [
        [[{ command: '/usr/bin/sudo', arguments: ['apt', 'update'] }], true],
        [[{ command: 'cat', arguments: ['x'] }, { command: 'sudo', arguments: ['tee', '/etc/x'] }], true],
        [[{ command: 'ssh', arguments: ['web2'] }], false],
        [[{ command: 'sudo', arguments: ['apt'] }, { command: 'ssh', arguments: ['web2'] }], false],
        [[{ command: 'sudo', arguments: ['-i'] }], false],
        [[{ command: 'sudo', arguments: ['-u', 'bob', 'bash'] }], false],
        [[{ command: 'sudo', arguments: ['ssh', 'web2'] }], false],
        [[{ command: 'sudo', arguments: [] }], false], // arguments unreadable
        [[{ command: 'sudo' }], false],
        [[{ command: 'tmux', arguments: [] }], false],
        [[{ command: 'make', arguments: [] }], false], // sudo further down: not sure it is this host's
        [[{ command: '', arguments: [] }], false],
    ]
    for (const [children, expected] of cases) {
        const lookups = []
        const instance = new AutoSudoPasswordMiddleware(new LocalSudoContext(localSession(children), localBackend), storageOf(async t => {
            lookups.push(t)
            return 'LOCAL_PW'
        }))
        const io = harness(instance)
        assert.equal(await promptFor(instance, io, 'dave'), expected, JSON.stringify(children))
        if (expected) {
            assert.deepEqual(lookups, [{ user: 'dave', host: 'local://mylaptop' }])
        }
        instance.close()
    }
})

test('a typed password is offered for saving once sudo takes it, for the prompt\'s user and host', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const asked = [], saved = []
    const children = [{ command: 'sudo', arguments: ['apt', 'update'] }]
    const instance = new AutoSudoPasswordMiddleware(
        new LocalSudoContext(localSession(children), localBackend),
        { load: async () => null, save: async (target, password) => { saved.push({ target, password }) } },
        async target => { asked.push(target); return true },
    )
    const io = harness(instance)
    assert.equal(await promptFor(instance, io, 'dave'), false)
    instance.feedFromTerminal(Buffer.from('wrong\r'))
    instance.feedFromSession(Buffer.from('\r\n'))
    await setImmediate()
    // rejected: sudo asks again
    instance.feedFromSession(Buffer.from('Sorry, try again.\r\n[sudo] password for dave: '))
    await setImmediate()
    await setImmediate()
    instance.feedFromTerminal(Buffer.from('s3cr'))
    instance.feedFromTerminal(Buffer.from('x\x7fet\r'))
    instance.feedFromSession(Buffer.from('\r\nHit:1 http://archive\r\n'))
    await setImmediate()
    t.mock.timers.tick(SAVE_OFFER_DELAY)
    await setImmediate()
    await setImmediate()
    assert.deepEqual(asked, [{ user: 'dave', host: 'local://mylaptop' }])
    assert.deepEqual(saved, [{ target: { user: 'dave', host: 'local://mylaptop' }, password: 's3cret' }])
    assert.doesNotMatch(io.sent, /dave/)
    instance.close()
})

test('nothing typed at an untrusted prompt is kept or offered for saving', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const asked = []
    const instance = new AutoSudoPasswordMiddleware(
        new LocalSudoContext(localSession([{ command: 'ssh', arguments: ['web2'] }]), localBackend),
        { load: async () => null, save: async () => undefined },
        async target => { asked.push(target); return true },
    )
    const io = harness(instance)
    await promptFor(instance, io, 'dave')
    instance.feedFromTerminal(Buffer.from('remote-pw\r'))
    await setImmediate()
    t.mock.timers.tick(SAVE_OFFER_DELAY)
    await setImmediate()
    assert.deepEqual(asked, [])
    instance.close()
})

test('a saved password that sudo rejects is not offered again in the session', async () => {
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => 'STALE'))
    const io = harness(instance)
    assert.ok(await promptFor(instance, io, 'test'))
    instance.feedFromTerminal(Buffer.from([13]))
    instance.feedFromSession(Buffer.from('\r\nSorry, try again.\r\n'))
    assert.equal(await promptFor(instance, io, 'test'), false)
    instance.close()
})

test('typing the password that is already saved does not ask to save it again', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const asked = []
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => 'SAME'), async target => { asked.push(target); return true })
    const io = harness(instance)
    assert.ok(await promptFor(instance, io, 'test'))
    instance.feedFromTerminal(Buffer.from('SAME\r'))
    await setImmediate()
    t.mock.timers.tick(SAVE_OFFER_DELAY)
    await setImmediate()
    assert.deepEqual(asked, [])
    instance.close()
})

test('fires again at the prompt after a wrong password', async () => {
    const usernames = []
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => null))
    instance.handlePrompt = async username => { usernames.push(username) }
    instance.feedFromSession(Buffer.from('[sudo] password for test: '))
    instance.feedFromTerminal(Buffer.from('wrong\r'))
    instance.feedFromSession(Buffer.from('\r\n'))
    instance.feedFromSession(Buffer.from('Sorry, try again.\r\n[sudo] password for test: '))
    assert.deepEqual(usernames, ['test', 'test'])
    instance.close()
})

test('ignores a prompt that scrolled past or is on the alternate screen', async () => {
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => 'FIXTURE_SECRET'))
    const io = harness(instance)
    instance.feedFromSession(Buffer.from('[sudo] password for test: \r\n$ '))
    instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[H[sudo] password for test: '))
    await setImmediate()
    await setImmediate()
    assert.doesNotMatch(io.terminal, /Press Enter/)
    instance.feedFromSession(Buffer.from('\x1b[?1049l\r\n\x1b[1m[sudo] password for test: \x1b[0m'))
    await setImmediate()
    await setImmediate()
    assert.match(io.terminal, /Press Enter/)
    instance.close()
})

/** A sudo prompt drawn by tmux in a pane: cursor placed on the line, no line break */
async function tmuxPromptFor (instance, io, user) {
    io.terminal = ''
    instance.feedFromSession(Buffer.from(`\x1b[12;1H[sudo] password for ${user}: \x1b[K`))
    await setImmediate()
    await setImmediate()
    return /Press Enter/.test(io.terminal)
}

test('alternate screen: off by default, offered once per prompt where the profile allows it', async () => {
    for (const allowed of [false, true]) {
        const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => 'FIXTURE_SECRET'), undefined, () => allowed)
        const io = harness(instance)
        instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[H'))
        assert.equal(await tmuxPromptFor(instance, io, 'test'), allowed)
        if (!allowed) {
            instance.close()
            continue
        }
        // drawn with the cursor saved and restored, so tmux's cursor stays where it was
        const hint = io.terminal.slice(io.terminal.indexOf('\x1b7'))
        assert.ok(hint.startsWith('\x1b7\x1b[30m') && hint.includes('Press Enter') && hint.endsWith('\x1b8'), JSON.stringify(io.terminal))
        // a status line redraw that returns to the prompt doesn't offer it again
        io.terminal = ''
        instance.feedFromSession(Buffer.from('\x1b[24;1H[0] 0:bash*\x1b[12;27H'))
        await setImmediate()
        await setImmediate()
        assert.equal(io.terminal, '\x1b[24;1H[0] 0:bash*\x1b[12;27H')
        instance.feedFromTerminal(Buffer.from([13]))
        assert.ok(io.terminal.endsWith(`\x1b7${' '.repeat(43)}\x1b8`), JSON.stringify(io.terminal))
        assert.equal(io.sent, 'FIXTURE_SECRET\n')
        instance.close()
    }
})

test('alternate screen: an overlong cursor line is never a prompt', async () => {
    const instance = new AutoSudoPasswordMiddleware(trusting, storageOf(async () => 'FIXTURE_SECRET'), undefined, () => true)
    const io = harness(instance)
    instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[12;1H' + 'x'.repeat(5000)))
    io.terminal = ''
    instance.feedFromSession(Buffer.from('[sudo] password for test: '))
    await setImmediate()
    await setImmediate()
    assert.doesNotMatch(io.terminal, /Press Enter/)
    instance.close()
})

test('SSH, alternate screen: trusted inside a multiplexer on this host only', async () => {
    for (const [lines, expected] of [
        [['tmux'], true],
        [['tmux attach -t main'], true],
        [['ssh web2', 'tmux'], false],
        [['ssh web2 htop'], false],
    ]) {
        const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async () => 'ALICE_WEB1'), undefined, () => true)
        const io = harness(instance)
        for (const line of lines) {
            run(instance, line)
        }
        instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[H'))
        assert.equal(await tmuxPromptFor(instance, io, 'alice'), expected, lines.join(' / '))
        instance.close()
    }
    // with the profile not allowing it, tmux stays untrusted
    const instance = new AutoSudoPasswordMiddleware(new SSHSudoContext(sshProfile, sshPasswords({})), storageOf(async () => 'ALICE_WEB1'))
    const io = harness(instance)
    run(instance, 'tmux')
    instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[H'))
    assert.equal(await tmuxPromptFor(instance, io, 'alice'), false)
    instance.close()
})

test('local, alternate screen: trusted when the shell only runs a multiplexer client', async () => {
    for (const [children, expected] of [
        [[{ command: 'tmux', arguments: [] }], true],
        [[{ command: '/usr/bin/screen', arguments: ['-r'] }], true],
        [[{ command: 'tmux' }, { command: 'ssh', arguments: ['web2'] }], false],
        [[{ command: 'vim', arguments: [] }], false],
        [[], false],
    ]) {
        const instance = new AutoSudoPasswordMiddleware(new LocalSudoContext(localSession(children), localBackend), storageOf(async () => 'LOCAL_PW'), undefined, () => true)
        const io = harness(instance)
        instance.feedFromSession(Buffer.from('\x1b[?1049h\x1b[H'))
        assert.equal(await tmuxPromptFor(instance, io, 'dave'), expected, JSON.stringify(children))
        instance.close()
    }
})
