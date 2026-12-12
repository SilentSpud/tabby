import test from 'node:test'
import assert from 'node:assert/strict'
import { parseQuickConnectTarget } from '../src/services/quickConnectTarget'

const ok = (input: string) => {
    const r = parseQuickConnectTarget(input)
    assert.ok('target' in r, `${input} -> ${JSON.stringify(r)}`)
    return r.target
}
const err = (input: string) => {
    const r = parseQuickConnectTarget(input)
    assert.ok('error' in r, `${input} -> ${JSON.stringify(r)}`)
    return r.error
}

test('host names and IPv4 addresses', () => {
    assert.deepEqual(ok('example.com'), { host: 'example.com', user: undefined, port: undefined })
    assert.deepEqual(ok('  10.0.0.5\n'), { host: '10.0.0.5', user: undefined, port: undefined })
    assert.deepEqual(ok('db-1'), { host: 'db-1', user: undefined, port: undefined })
})

test('user and port only when given', () => {
    assert.deepEqual(ok('admin@10.0.0.5:2222'), { host: '10.0.0.5', user: 'admin', port: 2222 })
    assert.deepEqual(ok('me@corp.example@host'), { host: 'host', user: 'me@corp.example', port: undefined })
})

test('IPv6, bare and in brackets', () => {
    assert.deepEqual(ok('fe80::1'), { host: 'fe80::1', user: undefined, port: undefined })
    assert.deepEqual(ok('::1'), { host: '::1', user: undefined, port: undefined })
    assert.deepEqual(ok('[2001:db8::2]:22'), { host: '2001:db8::2', user: undefined, port: 22 })
    assert.deepEqual(ok('root@[fe80::1%eth0]'), { host: 'fe80::1%eth0', user: 'root', port: undefined })
})

test('refuses what is not a single host', () => {
    assert.equal(err(''), 'empty')
    assert.equal(err('   '), 'empty')
    assert.equal(err('ssh root@host'), 'whitespace')
    assert.equal(err('host\nrm -rf /'), 'whitespace')
    assert.equal(err('host;reboot'), 'host')
    assert.equal(err('http://host'), 'port')
    assert.equal(err('-oProxyCommand=x'), 'host')
    assert.equal(err('10.0.0.256'), 'host')
    assert.equal(err('10.0.5'), 'host')
    assert.equal(err('host:0'), 'port')
    assert.equal(err('host:70000'), 'port')
    assert.equal(err('host:'), 'port')
    assert.equal(err('[nothex]:22'), 'host')
    assert.equal(err('@host'), 'user')
})
