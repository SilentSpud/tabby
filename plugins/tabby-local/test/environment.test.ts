import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { hostInfo, setHostInfo } from 'tabby-core'
import { resolveGuestCWD } from '../src/wslPath'
import { findKey, getEnvironment, substituteEnv } from '../src/environment'

const originalPlatform = hostInfo.platform

afterEach(() => setHostInfo({ platform: originalPlatform }))

describe('resolveGuestCWD', () => {
    it('maps POSIX guest paths onto fsBase', () => {
        assert.equal(resolveGuestCWD('/home/x', '\\\\wsl$\\Ubuntu'), '\\\\wsl$\\Ubuntu\\home\\x')
        assert.equal(resolveGuestCWD('C:\\Users\\x', '\\\\wsl$\\Ubuntu'), 'C:\\Users\\x')
        assert.equal(resolveGuestCWD('/home/x', null), '/home/x')
        assert.equal(resolveGuestCWD(null, '\\\\wsl$\\Ubuntu'), null)
        assert.equal(resolveGuestCWD(undefined, null), undefined)
    })
})

describe('environment', () => {
    it('substitutes $VAR on POSIX', () => {
        setHostInfo({ platform: 'linux' })
        assert.deepEqual(substituteEnv({ A: '$HOME/bin:$MISSING' }, { HOME: '/home/u' }), { A: '/home/u/bin:' })
        assert.equal(findKey({ Path: 'x' }, 'PATH'), undefined)
    })

    it('substitutes %VAR% case-insensitively on Windows', () => {
        setHostInfo({ platform: 'win32' })
        assert.deepEqual(substituteEnv({ A: '%userprofile%\\x' }, { USERPROFILE: 'C:\\u' }), { A: 'C:\\u\\x' })
        assert.equal(findKey({ Path: 'x' }, 'PATH'), 'Path')
    })

    it('caches env_vars and refreshes on request (Windows)', async () => {
        setHostInfo({ platform: 'win32' })
        const calls: any[] = []
        const backend: any = { system: { envVars: async (o?: any) => { calls.push(o); return { N: String(calls.length) } } } }
        assert.equal((await getEnvironment(backend)).N, '1')
        assert.equal((await getEnvironment(backend)).N, '1')
        assert.equal((await getEnvironment(backend, true)).N, '2')
        assert.deepEqual(calls[1], { refresh: true })
    })
})
