import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import ts from 'typescript'

// SSHMultiplexerService carries a decorator, which Node's type stripping cannot load, so the service
// source is transpiled with the TypeScript compiler and evaluated with a stubbed `tabby-core`.
const require = createRequire(import.meta.url)
const { Subject } = require('rxjs')
const source = readFileSync(new URL('../src/services/sshMultiplexer.service.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
} }).outputText
const serviceModule: { exports: any } = { exports: {} }
class AuthenticatedSSHClient { }
/** Stands in for SSHSession: prepareSession only builds one, links it to its jump host and destroys it on failure */
class FakeSession {
    open = false
    destroyed = false
    refs = 0
    jumpChannel: unknown = null
    willDestroy$ = new Subject()
    ssh: unknown = null
    profile: any
    constructor (_injector: unknown, profile: any) {
        this.profile = profile
    }
    ref () { this.refs++ }
    unref () { this.refs-- }
    async destroy () {
        this.destroyed = true
        this.willDestroy$.next()
        this.willDestroy$.complete()
    }
}
// eslint-disable-next-line @typescript-eslint/no-implied-eval
new Function('require', 'module', 'exports', compiled)((name: string) => {
    if (name === 'tabby-core') {
        return { _: (value: string) => value, Injectable: () => (value: any) => value, ProfileStartupError: class extends Error { } }
    }
    if (name === '../russh') {
        return { AuthenticatedSSHClient }
    }
    if (name === '../session/ssh') {
        return { SSHSession: FakeSession }
    }
    return require(name)
}, serviceModule, serviceModule.exports)
const idleStartup = { begin: () => ({ done () {}, fail () {} }), isPending: () => false, waitFor: async () => false }
const translate = { instant: (text: string) => text }
/** Jump host ordering has its own tests (sshMultiplexer.startup.test.ts) */
class SSHMultiplexerService extends serviceModule.exports.SSHMultiplexerService {
    constructor (profilesService: any) {
        super(profilesService, idleStartup, translate)
    }
}
const profile = { type: 'ssh', name: 'test', options: { host: 'test.invalid', user: 'test', port: 22 } }
const create = () => new SSHMultiplexerService({ getConfigProxyForProfile: (value: any) => value })
const session = () => ({ profile, isReusable: true, willDestroy$: new Subject() })

test('returns live sessions and evicts sessions that become unusable', async () => {
    const cache = create(), current = session()
    await cache.addSession(current)
    assert.equal(await cache.getSession(profile), current)
    current.isReusable = false
    assert.equal(await cache.getSession(profile), null)
    assert.equal(await cache.getSession(profile), null)
})

test('does not cache a session destroyed while its key is resolving', async () => {
    const cache = create(), current = session()
    const adding = cache.addSession(current)
    current.willDestroy$.next()
    current.willDestroy$.complete()
    await adding
    assert.equal(await cache.getSession(profile), null)
})

test('does not cache an unusable session and releases its observer', async () => {
    const cache = create(), current = session()
    current.isReusable = false
    await cache.addSession(current)
    assert.equal(await cache.getSession(profile), null)
    assert.equal(current.willDestroy$.observers.length, 0)
})

test('old-session teardown cannot evict a live replacement', async () => {
    const cache = create(), old = session(), replacement = session()
    await cache.addSession(old)
    await cache.addSession(replacement)
    old.willDestroy$.next()
    assert.equal(await cache.getSession(profile), replacement)
    replacement.willDestroy$.next()
    assert.equal(await cache.getSession(profile), null)
})

test('failed key resolution releases the early destruction observer', async () => {
    const cache = new SSHMultiplexerService({
        getConfigProxyForProfile: (value: any) => value,
        getProfiles: async () => { throw new Error('profiles unavailable') },
    })
    const current = { ...session(), profile: { ...profile, options: { ...profile.options, jumpHost: 'jump' } } }
    await assert.rejects(cache.addSession(current), /profiles unavailable/)
    assert.equal(current.willDestroy$.observers.length, 0)
})

test('does not share a connection between profiles picking different agent keys', async () => {
    const cache = create(), current = session()
    await cache.addSession(current)
    const strict = { ...profile, options: { ...profile.options, agentPublicKey: 'ssh-ed25519 AAAA', agentIdentitiesOnly: true } }
    assert.equal(await cache.getSession(strict), null)
})

const jumpProfile = { type: 'ssh', id: 'jump', name: 'Jump', options: { host: 'jump.invalid', user: 'test', port: 22 } }
const behindJump = { ...profile, options: { ...profile.options, port: 2222, jumpHost: 'jump' } }
const withProfiles = (profiles: any[]) => new SSHMultiplexerService({
    getConfigProxyForProfile: (value: any) => value,
    getProfiles: async () => profiles,
})
/** A connected jump host whose forward channel `open` answers */
const jumpSession = (open: (target: any) => Promise<unknown>) => {
    const jump = new FakeSession(null, jumpProfile)
    jump.ssh = Object.assign(new AuthenticatedSSHClient(), { openTCPForwardChannel: open })
    return jump
}

test('prepareSession reuses an open connection only when multiplexing and the profile allows it', async () => {
    const cache = create(), current = session()
    await cache.addSession(current)
    const reusable = { ...profile, options: { ...profile.options, reuseSession: true } }
    assert.deepEqual(await cache.prepareSession(null, reusable, { multiplex: true, connectJumpHost: assert.fail }), { session: current, reused: true })
    const fresh = await cache.prepareSession(null, reusable, { multiplex: false, connectJumpHost: assert.fail })
    assert.equal(fresh.reused, false)
    assert.ok(fresh.session instanceof FakeSession)
    const notShared = await cache.prepareSession(null, profile, { multiplex: true, connectJumpHost: assert.fail })
    assert.equal(notShared.reused, false)
})

test('prepareSession opens the channel through the jump host and holds it while the session lives', async () => {
    const targets: any[] = []
    const jump = jumpSession(async target => { targets.push(target); return 'channel' })
    const asked: any[] = []
    const { session: prepared } = await withProfiles([jumpProfile]).prepareSession(null, behindJump, {
        multiplex: false,
        connectJumpHost: async (p: any, multiplex: boolean) => { asked.push([p.id, multiplex]); return jump },
    })
    assert.deepEqual(asked, [['jump', false]])
    assert.equal(prepared.jumpChannel, 'channel')
    assert.deepEqual(targets, [{ addressToConnectTo: 'test.invalid', portToConnectTo: 2222, originatorAddress: '127.0.0.1', originatorPort: 0 }])
    assert.equal(jump.refs, 1)
    await prepared.destroy()
    assert.equal(jump.refs, 0)
})

test('prepareSession closes the session when its jump host goes', async () => {
    const jump = jumpSession(async () => 'channel')
    const { session: prepared } = await withProfiles([jumpProfile]).prepareSession(null, behindJump, { multiplex: true, connectJumpHost: async () => jump })
    prepared.open = true
    await jump.destroy()
    assert.equal(prepared.destroyed, true)
})

test('prepareSession reports a refused jump channel and releases the jump host', async () => {
    const jump = jumpSession(async () => { throw new Error('administratively prohibited') })
    const reported: any[] = []
    await assert.rejects(withProfiles([jumpProfile]).prepareSession(null, behindJump, {
        multiplex: true,
        connectJumpHost: async () => jump,
        onJumpChannelError: (error: any, p: any) => reported.push([error.message, p.id]),
    }), /administratively prohibited/)
    assert.deepEqual(reported, [['administratively prohibited', 'jump']])
    assert.equal(jump.refs, 0)
})

test('prepareSession rejects a jump host missing from the config', async () => {
    await assert.rejects(
        withProfiles([]).prepareSession(null, behindJump, { multiplex: true, connectJumpHost: assert.fail }),
        /jump host "jump" not found/,
    )
})
