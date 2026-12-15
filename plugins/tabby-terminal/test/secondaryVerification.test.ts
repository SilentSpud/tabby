import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import {
    BUILTIN_OTP_RULE, SecondaryVerificationRule, VerificationSession, VerificationTarget, baseVerificationTarget, globMatches, hostPatternIsSpecific,
    newRule, promptMatches, registerVerificationTargetProvider, ruleMatchesTarget, ruleScopeProblem, rulesMatchingPrompt, targetForProfile,
} from '../src/features/secondaryVerification/rules.ts'
import { CursorLine, altScreenSwitch } from '../src/promptLine.ts'
import { PROMPT_QUIET_DELAY, SecondaryVerificationMiddleware } from '../src/features/secondaryVerification/middleware.ts'

const encode = (s: string) => new TextEncoder().encode(s)
const decode = (b: Uint8Array) => new TextDecoder().decode(b)

function rule (fields: Partial<SecondaryVerificationRule> = {}): SecondaryVerificationRule {
    return {
        ...newRule(fields.id ?? 'r1'),
        prompt: 'Passcode',
        host: '*.example.com',
        channels: ['keyboard-interactive', 'terminal'],
        answer: { kind: 'vault', type: 'secret', key: { id: 'x' } },
        ...fields,
    }
}

const sshTarget: VerificationTarget = { type: 'ssh', profileId: 'p1', host: 'bastion.example.com', port: 22, user: 'alice' }

test('prompts match as text (case-insensitive by default) or as a regex', () => {
    assert.ok(promptMatches(rule(), 'Enter PASSCODE: '))
    assert.ok(!promptMatches(rule({ caseSensitive: true }), 'Enter PASSCODE: '))
    assert.ok(!promptMatches(rule({ prompt: 'a.c' }), 'abc'))
    assert.ok(promptMatches(rule({ prompt: '^Duo .*code:\\s*$', regex: true }), 'Duo passcode: '))
    assert.ok(!promptMatches(rule({ prompt: '(', regex: true }), '('))
    assert.ok(!promptMatches(rule({ prompt: '' }), 'anything'))
    assert.ok(promptMatches(BUILTIN_OTP_RULE, 'Verification code: '))
    assert.ok(!promptMatches(BUILTIN_OTP_RULE, 'Password: '))
})

test('globs match whole values, case-insensitively', () => {
    assert.ok(globMatches('*.example.com', 'Bastion.EXAMPLE.com'))
    assert.ok(!globMatches('*.example.com', 'example.com.evil.net'))
    assert.ok(globMatches('host-?', 'host-1'))
    assert.ok(!globMatches('host-?', 'host-12'))
    assert.ok(globMatches('a+b(c)', 'a+b(c)'))
})

test('targets: profile, type, host, port and user', () => {
    assert.ok(ruleMatchesTarget(rule(), sshTarget))
    assert.ok(ruleMatchesTarget(rule({ profiles: ['p1'], types: ['ssh'], host: '*.example.com', port: 22, user: 'al*' }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ profiles: ['p2'] }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ types: ['telnet'] }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ host: 'other.example.com' }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ port: 2222 }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ user: 'bob' }), sshTarget))
    // a rule that names a host never matches a target without one
    assert.ok(!ruleMatchesTarget(rule({ host: '*' }), { type: 'local' }))
    // the default port counts when the profile has none
    assert.ok(ruleMatchesTarget(rule({ host: 'h', port: 23 }), { type: 'telnet', host: 'h' }))
    // a vault secret is only given to connections the rule names
    assert.ok(!ruleMatchesTarget(rule({ host: '' }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ host: '*' }), sshTarget))
    assert.ok(ruleMatchesTarget(rule({ host: '', profiles: ['p1'] }), sshTarget))
    assert.ok(!newRule('n').channels.includes('terminal'))
    // the built-in rule needs a connection's own secret
    assert.ok(!ruleMatchesTarget(BUILTIN_OTP_RULE, { type: 'ssh', host: 'h' }))
    assert.ok(ruleMatchesTarget(BUILTIN_OTP_RULE, { type: 'ssh', host: 'h', connectionKey: { host: 'h' } }))
    assert.ok(!ruleMatchesTarget(BUILTIN_OTP_RULE, targetForProfile({ type: 'local', options: {} })))
})

test('a host pattern with wildcards needs two literal labels to name connections', () => {
    for (const host of ['bastion', 'bastion.example.com', '10.0.0.1', '*.example.com', 'db?.example.com', '10.0.0.*', '*.*.example.com']) {
        assert.ok(hostPatternIsSpecific(host), host)
    }
    for (const host of ['', ' ', '*', '*.*', '*.com', '*a*', 'example.*', '*example.com', 'web*', '.', '*..com']) {
        assert.ok(!hostPatternIsSpecific(host), host)
    }
    assert.equal(ruleScopeProblem(rule({ host: '' })), 'unscoped')
    assert.equal(ruleScopeProblem(rule({ host: '*.com' })), 'broad-host')
    assert.equal(ruleScopeProblem(rule({ host: '*.com', profiles: ['p1'] })), null)
    assert.equal(ruleScopeProblem(rule({ host: '*.example.com' })), null)
    assert.ok(!ruleMatchesTarget(rule({ host: '*.com' }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ host: '*a*' }), sshTarget))
    assert.ok(!ruleMatchesTarget(rule({ host: '*.*' }), sshTarget))
})

test('targetForProfile asks the provider registered for the profile type', () => {
    const base = targetForProfile({ type: 'telnet', id: 'p', options: { host: 'h', user: 'u' } })
    assert.deepEqual(base, { type: 'telnet', profileId: 'p', host: 'h', port: 23, user: 'u', connectionKey: null })
    assert.equal(targetForProfile({ type: 'telnet', options: { host: 'h', user: 'u', port: 2323 } }, 'root').user, 'root')
    // no provider: no type knows its own key
    assert.equal(targetForProfile({ type: 'fake', options: { host: 'h' } }).connectionKey, null)

    registerVerificationTargetProvider('fake', {
        getVerificationTarget: (profile, user) => ({ ...baseVerificationTarget(profile, user), connectionKey: { id: profile.id } }),
    })
    const target = targetForProfile({ type: 'fake', id: 'p', options: { host: 'h' } }, 'me')
    assert.deepEqual(target, { type: 'fake', profileId: 'p', host: 'h', port: null, user: 'me', connectionKey: { id: 'p' } })
    assert.ok(ruleMatchesTarget({ ...BUILTIN_OTP_RULE, types: ['fake'] }, target))
})

test('a session fires each rule once, within its window, on a matching prompt and target', () => {
    let now = 1000
    const rules = [rule({ id: 'a', windowSeconds: 10 }), rule({ id: 'b', prompt: 'token', channels: ['keyboard-interactive'] })]
    const session = new VerificationSession(() => rules, 1000, () => now)
    assert.equal(session.find('Password:', 'terminal', sshTarget), null)
    assert.equal(session.find('Passcode:', 'terminal', { ...sshTarget, type: 'serial' })?.id, 'a')
    assert.equal(session.find('token:', 'terminal', sshTarget), null, 'not for this channel')
    assert.equal(session.find('token:', 'keyboard-interactive', sshTarget)?.id, 'b')

    const a = session.find('Passcode:', 'terminal', sshTarget)!
    session.markFired(a)
    assert.equal(session.find('Passcode:', 'terminal', sshTarget), null, 'fired already')

    const later = new VerificationSession(() => rules, 1000, () => now)
    now = 1000 + 10_001
    assert.equal(later.find('Passcode:', 'terminal', sshTarget), null, 'past the window')
    rules[0].enabled = false
    now = 1000
    assert.equal(later.find('Passcode:', 'terminal', sshTarget), null, 'disabled')
})

test('the test field lists enabled rules whose prompt matches', () => {
    const rules = [rule({ id: 'a' }), rule({ id: 'b', prompt: 'code' }), rule({ id: 'c', enabled: false })]
    assert.deepEqual(rulesMatchingPrompt(rules, 'Passcode:').map(r => r.id), ['a', 'b'])
    assert.deepEqual(rulesMatchingPrompt(rules, 'Passcode:', 'keyboard-interactive').map(r => r.id), ['a', 'b'])
})

test('the cursor line is what follows the last line break, without escapes', () => {
    const line = new CursorLine()
    line.push(encode('Passcode: \r\n$ '))
    assert.equal(line.text(), '$ ')
    line.push(encode('\r\n\x1b[1mDuo pass'))
    line.push(encode('code:\x1b[0m '))
    assert.equal(line.text(), 'Duo passcode: ')
    line.push(encode('\x1b[?1049h'))
    assert.equal(line.text(), null)
    line.push(encode('\x1b[?1049l\r\nPasscode:'))
    assert.equal(line.text(), 'Passcode:')
    line.push(new Uint8Array(10000).fill(0x41))
    assert.equal(line.text(), null)
})

test('altScreenSwitch', () => {
    assert.equal(altScreenSwitch(encode('plain')), null)
    assert.equal(altScreenSwitch(encode('\x1b[?1049h\x1b[H')), true)
    assert.equal(altScreenSwitch(encode('\x1b[?1049h...\x1b[?1049l')), false)
    assert.equal(altScreenSwitch(encode('\x1b[?25l\x1b[?2004h')), null)
})

function setup (rules: SecondaryVerificationRule[], options: { screen?: () => string|null|undefined, answer?: string|null } = {}) {
    const session = new VerificationSession(() => rules, Date.now())
    const sent: string[] = []
    const shown: string[] = []
    const entered: string[] = []
    let answers = 0
    const middleware = new SecondaryVerificationMiddleware({
        session,
        target: () => sshTarget,
        answer: async () => { answers++; return options.answer === undefined ? 's3cret' : options.answer },
        entered: r => entered.push(r.id),
        screenLine: options.screen,
    })
    middleware.outputToSession$.subscribe(d => sent.push(decode(d)))
    middleware.outputToTerminal$.subscribe(d => shown.push(decode(d)))
    return { middleware, sent, shown, entered, answers: () => answers }
}

async function flushAsync () {
    for (let i = 0; i < 5; i++) {
        await Promise.resolve()
    }
}

test('terminal: answers a prompt on the cursor line once the output goes quiet, once', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { middleware, sent, shown, entered } = setup([rule()])
        middleware.feedFromSession(encode('Welcome\r\nDuo Passcode: '))
        assert.deepEqual(shown, ['Welcome\r\nDuo Passcode: '])
        mock.timers.tick(PROMPT_QUIET_DELAY - 1)
        assert.deepEqual(sent, [])
        mock.timers.tick(1)
        await flushAsync()
        assert.deepEqual(sent, ['s3cret\r'])
        assert.deepEqual(entered, ['r1'])

        // a wrong answer brings the prompt back: not answered again
        middleware.feedFromSession(encode('\r\nInvalid passcode\r\nDuo Passcode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(sent, ['s3cret\r'])
    } finally {
        mock.timers.reset()
    }
})

test('terminal: refuses prompt text that is not on the cursor line', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { middleware, sent } = setup([rule()])
        // `cat` of a file holding the prompt: followed by more lines, then the shell prompt
        middleware.feedFromSession(encode('Passcode:\r\nmore text\r\n$ '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        // the same, arriving in chunks: the next chunk comes before the output goes quiet
        middleware.feedFromSession(encode('Passcode:'))
        mock.timers.tick(PROMPT_QUIET_DELAY - 50)
        middleware.feedFromSession(encode('\r\n$ '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(sent, [])
    } finally {
        mock.timers.reset()
    }
})

test('terminal: not in the alternate screen, nor when the screen shows another line', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const alt = setup([rule()])
        alt.middleware.feedFromSession(encode('\x1b[?1049hPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(alt.sent, [])

        const altScreen = setup([rule()], { screen: () => null })
        altScreen.middleware.feedFromSession(encode('Passcode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(altScreen.sent, [])

        const moved = setup([rule()], { screen: () => 'some other line' })
        moved.middleware.feedFromSession(encode('Passcode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(moved.sent, [])

        const shown = setup([rule()], { screen: () => 'Passcode:' })
        shown.middleware.feedFromSession(encode('Passcode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(shown.sent, ['s3cret\r'])
    } finally {
        mock.timers.reset()
    }
})

test('terminal: typing cancels, and nothing is typed without an answer', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const typed = setup([rule()])
        typed.middleware.feedFromSession(encode('Passcode: '))
        typed.middleware.feedFromTerminal(encode('1'))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(typed.sent, ['1'])
        assert.equal(typed.answers(), 0)

        // a locked vault whose unlock was cancelled: the rule is used up, nothing typed
        const locked = setup([rule()], { answer: null })
        locked.middleware.feedFromSession(encode('Passcode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(locked.sent, [])
        locked.middleware.feedFromSession(encode('\r\nPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.equal(locked.answers(), 1)
    } finally {
        mock.timers.reset()
    }
})

test('terminal: only rules for the terminal channel', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const { middleware, sent } = setup([rule({ channels: ['keyboard-interactive'] })])
        middleware.feedFromSession(encode('Passcode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(sent, [])
    } finally {
        mock.timers.reset()
    }
})

test('terminal: reads output only while a terminal rule may answer, and works out the target only for a prompt', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
    try {
        const rules = [rule({ windowSeconds: 10 }), rule({ id: 'ki', windowSeconds: 600, channels: ['keyboard-interactive'] })]
        const session = new VerificationSession(() => rules, Date.now())
        let targets = 0
        const sent: string[] = []
        const shown: string[] = []
        const middleware = new SecondaryVerificationMiddleware({
            session,
            rules: () => rules,
            target: () => { targets++; return sshTarget },
            answer: async () => 's3cret',
            entered: () => null,
        })
        middleware.outputToSession$.subscribe(d => sent.push(decode(d)))
        middleware.outputToTerminal$.subscribe(d => shown.push(decode(d)))
        middleware.feedFromSession(encode('Welcome\r\n$ '))
        assert.equal(targets, 0, 'no prompt, no target')
        // past the terminal rule's window; the longer keyboard-interactive one doesn't count
        mock.timers.tick(11 * 1000)
        middleware.feedFromSession(encode('\r\nPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        // a longer window set now applies to the next session, not to one that stopped reading
        rules[0].windowSeconds = 600
        middleware.feedFromSession(encode('\r\nPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(sent, [])
        assert.equal(targets, 0)
        assert.deepEqual(shown, ['Welcome\r\n$ ', '\r\nPasscode: ', '\r\nPasscode: '])
    } finally {
        mock.timers.reset()
    }
})

test('terminal: with the rules given, a matching prompt in the window is still answered once', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
        const rules = [rule()]
        const session = new VerificationSession(() => rules, Date.now())
        const sent: string[] = []
        const middleware = new SecondaryVerificationMiddleware({
            session,
            rules: () => rules,
            target: () => sshTarget,
            answer: async () => 's3cret',
            entered: () => null,
        })
        middleware.outputToSession$.subscribe(d => sent.push(decode(d)))
        middleware.feedFromSession(encode('\x1b[?1049hPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(sent, [], 'not in the alternate screen')
        middleware.feedFromSession(encode('\x1b[?1049l\r\nPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        middleware.feedFromSession(encode('\r\nPasscode: '))
        mock.timers.tick(PROMPT_QUIET_DELAY)
        await flushAsync()
        assert.deepEqual(sent, ['s3cret\r'])
    } finally {
        mock.timers.reset()
    }
})
