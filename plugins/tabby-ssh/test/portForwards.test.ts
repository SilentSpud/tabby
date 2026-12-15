import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

// The session modules need the DI container and the native client, so their forward methods are
// compiled on their own against stubs.
function extractClass (path: string, className: string, names: string[], params: string[]): (...args: any[]) => any {
    const file = new URL(path, import.meta.url)
    const ast = ts.createSourceFile(file.pathname, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const cls = ast.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === className) as ts.ClassDeclaration
    const methods = names.map(name => cls.members.find(n => n.name?.getText(ast) === name)!.getText(ast))
    const code = ts.transpileModule(`return class { ${methods.join('\n')} }`, {
        compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function(...params, code) as any
}

class Forward {
    host = '127.0.0.1'
    toString () { return `forward ${(this as any).port}` }
}
class AuthenticatedSSHClient {}
const PortForwardType = { Local: 'Local', Remote: 'Remote', Dynamic: 'Dynamic' }
const Forwarding = extractClass('../src/session/sshForwarding.ts', 'SSHForwarding', [
    'applyProfilePortForwards', 'addPortForward', 'requestRemoteForward', 'cancelRemoteForwards',
], ['ForwardedPort', 'PortForwardType', '_', 'russh'])(Forward, PortForwardType, (x: string) => x, { AuthenticatedSSHClient })
const Session = extractClass('../src/session/ssh.ts', 'SSHSession', ['destroy'], [])()

const forward = (port = 1000, extra: Record<string, unknown> = {}): any => ({ type: 'Local', host: '127.0.0.1', port, targetAddress: 'localhost', targetPort: 22, ...extra })
const profile = (...forwardedPorts: any[]) => ({ options: { forwardedPorts } })
const logger = { info () { /* quiet */ }, warn () { /* quiet */ }, error () { /* quiet */ } }
const deniedError = () => Object.assign(new Error('Request denied'), { kind: 'requestDenied' })

/** An SSHForwarding with `host`, the session state it reads */
function forwarding (host: Record<string, any>) {
    return Object.assign(new Forwarding(), { host, pendingProfileForwards: new Map() })
}

function fixture () {
    const calls: any[] = [], errors: any[] = []
    const host = {
        isWeb: false, open: true, logger, forwardedPorts: [] as any[],
        notifications: { error: (...args: any[]) => errors.push(args) },
        translate: { instant: (x: string) => x },
    }
    const session = forwarding(host)
    session.addPortForward = async (fw: any) => { calls.push(fw); host.forwardedPorts.push(fw) }
    return { session, host, calls, errors }
}

function remoteHost (ssh: Record<string, unknown>) {
    return { open: true, logger, forwardedPorts: [] as any[], ssh: Object.assign(new AuthenticatedSSHClient(), ssh) }
}

test('a reused connection gains the forwards it lacks and keeps the ones it has', async () => {
    const f = fixture()
    await f.session.applyProfilePortForwards(profile(forward()))
    await f.session.applyProfilePortForwards(profile(forward(2000)))
    await f.session.applyProfilePortForwards(profile())
    assert.deepEqual(f.host.forwardedPorts.map((x: any) => x.port), [1000, 2000])
})

test('active forwards and duplicate entries are not forwarded again, whatever their description', async () => {
    const f = fixture()
    f.host.forwardedPorts.push(forward(1000, { description: 'Manual' }))
    await f.session.applyProfilePortForwards(profile(forward(1000, { description: 'Profile' }), forward(2000), forward(2000)))
    assert.deepEqual(f.calls.map(x => x.port), [2000])
})

test('a different target on the same port is a different tunnel', async () => {
    const f = fixture()
    f.host.forwardedPorts.push(forward())
    await f.session.applyProfilePortForwards(profile(forward(1000, { targetPort: 2222 })))
    assert.equal(f.calls.length, 1)
})

test('dynamic forwards match without their unused target', async () => {
    const f = fixture()
    f.host.forwardedPorts.push(forward(1080, { type: 'Dynamic', targetPort: 80 }))
    await f.session.applyProfilePortForwards(profile(forward(1080, { type: 'Dynamic', targetPort: 443 })))
    assert.equal(f.calls.length, 0)
})

test('an omitted bind host matches the default one', async () => {
    const f = fixture()
    f.host.forwardedPorts.push(forward())
    const config = forward()
    delete config.host
    await f.session.applyProfilePortForwards(profile(config))
    assert.equal(f.calls.length, 0)
})

test('concurrent tabs share one in-flight forward and both wait for it', async () => {
    const f = fixture()
    let release = () => { /* set below */ }
    const gate = new Promise<void>(resolve => { release = resolve })
    f.session.addPortForward = async (fw: any) => { f.calls.push(fw); await gate; f.host.forwardedPorts.push(fw) }
    let secondDone = false
    const first = f.session.applyProfilePortForwards(profile(forward()))
    const second = f.session.applyProfilePortForwards(profile(forward())).then(() => { secondDone = true })
    await Promise.resolve()
    assert.equal(f.calls.length, 1)
    assert.equal(secondDone, false)
    release()
    await Promise.all([first, second])
    assert.equal(f.host.forwardedPorts.length, 1)
})

test('a failed forward is reported once and can be retried', async () => {
    const f = fixture()
    const add = f.session.addPortForward
    f.session.addPortForward = async () => { throw new Error('Address in use') }
    await Promise.all([
        f.session.applyProfilePortForwards(profile(forward())),
        f.session.applyProfilePortForwards(profile(forward())),
    ])
    assert.equal(f.errors.length, 1)
    assert.equal(f.session.pendingProfileForwards.size, 0)
    f.session.addPortForward = add
    await f.session.applyProfilePortForwards(profile(forward()))
    assert.equal(f.host.forwardedPorts.length, 1)
})

test('the browser build forwards nothing', async () => {
    const f = fixture()
    f.host.isWeb = true
    await f.session.applyProfilePortForwards(profile(forward()))
    assert.equal(f.calls.length, 0)
})

test('a local bind that completes after the session closed is stopped and dropped', async () => {
    const host = { open: true, logger, forwardedPorts: [] as any[] }
    const session = forwarding(host)
    let bound = () => { /* set below */ }
    const listening = new Promise<void>(resolve => { bound = resolve })
    let stopped = 0
    const fw = Object.assign(new Forward(), forward(), {
        startLocalListener: () => listening,
        stopLocalListener: () => { stopped++ },
    })
    const adding = session.addPortForward(fw)
    host.open = false
    bound()
    await assert.rejects(adding, /Connection closed before the port forward was ready/)
    assert.equal(stopped, 1)
    assert.equal(host.forwardedPorts.length, 0)
})

test('a remote forward granted after the session closed is cancelled and dropped', async () => {
    let granted = () => { /* set below */ }
    const granting = new Promise<void>(resolve => { granted = resolve })
    const cancelled: any[] = []
    const host = remoteHost({
        forwardTCPPort: () => granting,
        stopForwardingTCPPort: async (...args: any[]) => { cancelled.push(args); throw new Error('gone') },
    })
    const adding = forwarding(host).addPortForward(Object.assign(new Forward(), forward(2000, { type: 'Remote' })))
    host.open = false
    granted()
    await assert.rejects(adding, /Connection closed before the port forward was ready/)
    assert.deepEqual(cancelled, [['127.0.0.1', 2000]])
    assert.equal(host.forwardedPorts.length, 0)
})

test('a remote forward is retried while the server denies the port', async () => {
    let attempts = 0
    const host = remoteHost({
        forwardTCPPort: async () => { if (++attempts < 3) { throw deniedError() } return 2000 },
    })
    await forwarding(host).requestRemoteForward(host.ssh, forward(2000, { type: 'Remote' }), 3, 0)
    assert.equal(attempts, 3)
})

test('a remote forward gives up after the last denial, and does not retry other errors', async () => {
    let attempts = 0
    const denied = remoteHost({ forwardTCPPort: async () => { attempts++; throw deniedError() } })
    await assert.rejects(forwarding(denied).requestRemoteForward(denied.ssh, forward(2000, { type: 'Remote' }), 3, 0), /Request denied/)
    assert.equal(attempts, 3)

    attempts = 0
    const broken = remoteHost({ forwardTCPPort: async () => { attempts++; throw new Error('RequestDenied') } })
    await assert.rejects(forwarding(broken).requestRemoteForward(broken.ssh, forward(2000, { type: 'Remote' }), 3, 0))
    assert.equal(attempts, 1)
})

/** An SSHSession whose `forwarding` reads the session itself, as the real one does */
function destroyable (ssh: Record<string, unknown>) {
    const events: string[] = []
    const session = Object.assign(new Session(), remoteHost(ssh), {
        events, destroyed: false, previouslyDisconnected: false,
        willDestroy: { next: () => events.push('willDestroy'), complete () { /* stub */ } },
        serviceMessage: { complete () { /* stub */ } },
    })
    session.forwarding = forwarding(session)
    return session
}

test('destroy cancels remote forwards before disconnecting', async () => {
    const session = destroyable({
        stopForwardingTCPPort: async (host: string, port: number) => { session.events.push(`cancel ${port}`) },
        disconnect: async () => { session.events.push('disconnect') },
    })
    session.forwardedPorts = [
        forward(1000),
        forward(2000, { type: 'Remote' }),
        forward(3000, { type: 'Remote' }),
    ]
    await session.destroy()
    assert.deepEqual(session.events, ['willDestroy', 'cancel 2000', 'cancel 3000', 'disconnect'])
})

test('destroy disconnects even when a cancel fails or never answers', async () => {
    const session = destroyable({
        stopForwardingTCPPort: (host: string, port: number) => port === 2000
            ? Promise.reject(new Error('denied'))
            : new Promise(() => { /* half-dead connection */ }),
        disconnect: async () => { session.events.push('disconnect') },
    })
    session.forwardedPorts = [forward(2000, { type: 'Remote' }), forward(3000, { type: 'Remote' })]
    session.forwarding.cancelRemoteForwards = Forwarding.prototype.cancelRemoteForwards.bind(session.forwarding, 10)
    await session.destroy()
    assert.deepEqual(session.events, ['willDestroy', 'disconnect'])
})

test('destroy after the server disconnected sends nothing', async () => {
    let calls = 0
    const session = destroyable({
        stopForwardingTCPPort: async () => { calls++ },
        disconnect: async () => { calls++ },
    })
    session.previouslyDisconnected = true
    session.forwardedPorts = [forward(2000, { type: 'Remote' })]
    await session.destroy()
    assert.equal(calls, 0)
})

test('a reused connection applies the tab profile forwards without waiting for them', async () => {
    const Tab = extractClass('../src/components/sshTab.component.ts', 'SSHTabComponent', ['setupOneSession'], [])()
    let requested: any = null
    const session = { open: true, applyProfilePortForwards: (p: any) => { requested = p; return new Promise(() => { /* slow bind */ }) } }
    const tab = Object.assign(new Tab(), {
        sshMultiplexer: { prepareSession: async () => ({ session, reused: true }) },
        attachSSHSessionHandlers () { /* stub */ },
    })
    const tabProfile = { options: { reuseSession: true, forwardedPorts: [forward()] } }
    assert.equal(await tab.setupOneSession({}, tabProfile), session)
    assert.equal(requested, tabProfile)
})

test('a forwarded-tcpip channel only reaches a remote forward, never a local one', async () => {
    const connects: any[] = []
    class Socket {
        connect (port: number, host: string) { connects.push([host, port]) }
        on () { /* stub */ }
    }
    const colors = { bgRed: { black: (x: string) => x } }
    const Server = extractClass('../src/session/sshForwarding.ts', 'SSHForwarding', ['handleServerChannels'], ['colors', 'Socket', 'PortForwardType'])(colors, Socket, PortForwardType)
    const messages: string[] = []
    const host = {
        logger, emitServiceMessage: (m: string) => messages.push(m),
        forwardedPorts: [
            forward(1000, { targetAddress: '192.168.1.10', targetPort: 445 }),
            forward(2000, { type: 'Remote', targetAddress: 'localhost', targetPort: 8080 }),
        ],
    }
    const session = Object.assign(new Server(), { host, setupSocketChannelEvents () { /* stub */ } })
    let open: (event: any) => Promise<void> = async () => { /* set below */ }
    const closed: number[] = []
    const ssh = {
        tcpChannelOpen$: { subscribe: (fn: any) => { open = fn } },
        x11ChannelOpen$: { subscribe () { /* stub */ } },
        agentChannelOpen$: { subscribe () { /* stub */ } },
        activateChannel: async (port: number) => ({ close: () => { closed.push(port) } }),
    }
    session.handleServerChannels(ssh)
    const event = (port: number) => ({ channel: port, clientAddress: 'evil', clientPort: 1, targetAddress: '127.0.0.1', targetPort: port })

    await open(event(1000))
    assert.deepEqual(connects, [])
    assert.deepEqual(closed, [1000])
    assert.match(messages.join('\n'), /Rejected incoming forwarded connection/)

    await open(event(2000))
    assert.deepEqual(connects, [['localhost', 8080]])
})
