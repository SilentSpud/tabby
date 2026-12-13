import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProxyCommand } from '../src/session/proxyCommand.ts'

test('expands host and the custom or default port', () => {
    assert.deepEqual(parseProxyCommand('nc %h %p', 'host.example', 2222), ['nc', 'host.example', '2222'])
    assert.deepEqual(parseProxyCommand('nc %h %p', 'host.example', null), ['nc', 'host.example', '22'])
    assert.deepEqual(parseProxyCommand('nc %h %p', 'host.example', undefined), ['nc', 'host.example', '22'])
})

test('expands the user, and to nothing when the profile has none', () => {
    assert.deepEqual(parseProxyCommand('ssh -W %h:%p -l %r jump', 'host.example', 22, 'alice'),
        ['ssh', '-W', 'host.example:22', '-l', 'alice', 'jump'])
    assert.deepEqual(parseProxyCommand('tool %r', 'host.example', 22), ['tool', ''])
    assert.deepEqual(parseProxyCommand('tool %r', 'host.example', 22, null), ['tool', ''])
    assert.deepEqual(parseProxyCommand('tool %r', 'h', 22, 'first.last@corp'), ['tool', 'first.last@corp'])
})

test('trims the host and accepts IPv6 addresses and zone IDs', () => {
    assert.deepEqual(parseProxyCommand('nc %h %p', '  host.example ', 22), ['nc', 'host.example', '22'])
    assert.deepEqual(parseProxyCommand('"/path with spaces/ssh" -W "[%h]:%p" jump', '::1', 2200),
        ['/path with spaces/ssh', '-W', '[::1]:2200', 'jump'])
    assert.deepEqual(parseProxyCommand('nc %h %p', 'fe80::1%eth0', 22), ['nc', 'fe80::1%eth0', '22'])
    assert.deepEqual(parseProxyCommand('nc %h', 'bücher.example', 22), ['nc', 'bücher.example'])
})

test('fails for %h without a host, but runs commands that do not use it', () => {
    assert.throws(() => parseProxyCommand('nc %h %p', '   ', 22), /uses %h but the profile has no host/)
    assert.throws(() => parseProxyCommand('nc %h %p', null, 22), /uses %h but the profile has no host/)
    assert.deepEqual(parseProxyCommand('ssh -W target:22 jump', '', 22), ['ssh', '-W', 'target:22', 'jump'])
    assert.deepEqual(parseProxyCommand('tool %%h', '', 22), ['tool', '%h'])
})

test('supports a literal percent and leaves other sequences alone', () => {
    assert.deepEqual(parseProxyCommand('tool %%h %h %% %x %n %C 100%', 'host', 22), ['tool', '%h', 'host', '%', '%x', '%n', '%C', '100%'])
    assert.deepEqual(parseProxyCommand('tool %%%h', 'host', 22), ['tool', '%host'])
})

test('never re-expands a value', () => {
    assert.deepEqual(parseProxyCommand('nc %h %p', 'a%pb', 22), ['nc', 'a%pb', '22'])
})

test('refuses host names that could inject into a shell', () => {
    const hosts = [
        'host; rm -rf ~',
        'host&&id',
        'host|id',
        '$(id)',
        '`id`',
        'host\'quote',
        'host"quote',
        'two words',
        'tab\there',
        'new\nline',
        '-oProxyCommand=id',
        'host>file',
        'host<file',
        '{a,b}',
        'a\\b',
        '*',
        'host?',
        '[::1]',
        '${IFS}',
        'nul\u0000',
    ]
    for (const host of hosts) {
        assert.throws(() => parseProxyCommand('sh -c "nc %h %p"', host, 22), /host name contains characters/, JSON.stringify(host))
    }
    // Only when %h is actually used
    assert.deepEqual(parseProxyCommand('nc jump 22', 'host; id', 22), ['nc', 'jump', '22'])
})

test('refuses user names that could inject into a shell', () => {
    const users = [
        '-oProxyCommand=id',
        'a;id',
        'a&id',
        'a|id',
        '$(id)',
        '`id`',
        'a b',
        'a\'b',
        'a"b',
        'a>b',
        'a(b)',
        '{a}',
        '$HOME',
        'trailing\\',
        'new\nline',
    ]
    for (const user of users) {
        assert.throws(() => parseProxyCommand('sh -c "ssh -l %r jump"', 'host', 22, user), /user name contains characters/, JSON.stringify(user))
    }
    assert.deepEqual(parseProxyCommand('nc %h %p', 'host', 22, 'a;id'), ['nc', 'host', '22'])
})

test('refuses ports that are not port numbers', () => {
    for (const port of ['22; id', '0', '65536', '-1', 'abc', '1e3'] as const) {
        assert.throws(() => parseProxyCommand('nc %h %p', 'host', port), /port is not valid/, port)
    }
    assert.deepEqual(parseProxyCommand('nc %h %p', 'host', '2222'), ['nc', 'host', '2222'])
})

test('keeps argument boundaries: values are expanded after splitting', () => {
    assert.deepEqual(parseProxyCommand('sh -c "exec nc %h %p"', 'host.example', 22), ['sh', '-c', 'exec nc host.example 22'])
    assert.deepEqual(parseProxyCommand('ssh -W %h:%p "jump host"', 'h', 1), ['ssh', '-W', 'h:1', 'jump host'])
})

test('still refuses shell operators and empty commands', () => {
    for (const command of ['nc %h %p | other', 'a && b', 'a > file', 'a; b']) {
        assert.throws(() => parseProxyCommand(command, 'host', 22), /shell operators/, command)
    }
    assert.throws(() => parseProxyCommand('   ', 'host', 22), /empty/)
})
