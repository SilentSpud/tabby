import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import * as russh from '../src/russh'
import { sha256 } from '../src/russh/encoding'
import { MockChannel, MockPlugin, tick } from './russhMock'

const PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOaF3ytYnxmsZpcv8mak1ktn37dkHVTBNcvSDj7wQz81 test'
const FINGERPRINT = 'SHA256:GqaG2QI15Ne1Gc844p+rQsegXQdGGBy+UpUudrlQvyQ'
const KEY_INFO = {
    algorithm: 'ssh-ed25519',
    fingerprint: FINGERPRINT,
    base64: PUBKEY.split(' ')[1],
    bytes: [...Buffer.from(PUBKEY.split(' ')[1], 'base64')],
}

let plugin: MockPlugin

beforeEach(() => {
    plugin = new MockPlugin()
    russh.setBackend(plugin)
})

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const dec = (b: Uint8Array): string => new TextDecoder().decode(b)

/** Connects with a mock that asks for host key approval first; returns the client and its event channel. */
async function connect (accept: (key: russh.SshPublicKey) => Promise<boolean> = async () => true): Promise<{ client: russh.SSHClient, events: MockChannel }> {
    let events!: MockChannel
    plugin.on('ssh_connect', async args => {
        events = args.onEvent
        events.onmessage({ clientId: 7, event: 'hostKey', data: { requestId: 99, key: KEY_INFO } })
        // Like the plugin, connect only resolves once the host key was answered.
        while (!plugin.callsOf('ssh_reply').length) {
            await tick()
        }
        if (!plugin.callsOf('ssh_reply')[0].args.payload) {
            throw { kind: 'ssh', message: 'UnknownKey' }
        }
        return { clientId: 7 }
    })
    const client = await russh.SSHClient.connect(await russh.SshTransport.newSocket('example.com:22'), accept, {
        preferred: { ciphers: ['aes256-gcm@openssh.com'] },
        keepaliveIntervalSeconds: 30,
    })
    return { client, events }
}

async function authenticated (): Promise<{ client: russh.AuthenticatedSSHClient, events: MockChannel }> {
    const { client, events } = await connect()
    plugin.on('ssh_auth_none', () => ({ success: true, partialSuccess: false, remainingMethods: [] }))
    const auth = await client.authenticateNone('me')
    if (!(auth instanceof russh.AuthenticatedSSHClient)) {
        throw new Error('not authenticated')
    }
    return { client: auth, events }
}

/** Opens and activates a session channel; returns it with its data/event IPC channels. */
async function channel (client: russh.AuthenticatedSSHClient): Promise<{ ch: russh.Channel, data: MockChannel, events: MockChannel }> {
    let data!: MockChannel, events!: MockChannel
    plugin.on('ssh_open_session_channel', () => ({ channel: 3 }))
    plugin.on('ssh_channel_activate', args => {
        assert.equal(args.channel, 3)
        data = args.onData
        events = args.onEvent
        return { id: 3 }
    })
    const ch = await client.activateChannel(await client.openSessionChannel())
    return { ch, data, events }
}

test('connect: transport, config and host key verification', async () => {
    let seen: russh.SshPublicKey | null = null
    const { client } = await connect(async key => {
        seen = key
        return true
    })
    assert.ok(client instanceof russh.SSHClient)
    const [c] = plugin.callsOf('ssh_connect')
    assert.deepEqual(c.args.transport, { kind: 'socket', address: 'example.com:22' })
    assert.deepEqual(c.args.config, {
        preferred: { ciphers: ['aes256-gcm@openssh.com'] },
        connectionTimeoutSeconds: null,
        keepaliveIntervalSeconds: 30,
        keepaliveCountMax: 3,
    })
    assert.equal(seen!.fingerprint(), FINGERPRINT)
    assert.equal(seen!.algorithm(), 'ssh-ed25519')
    assert.deepEqual(plugin.callsOf('ssh_reply')[0].args, { clientId: 7, requestId: 99, payload: true })
})

test('connect: rejected or failing host key callbacks answer false', async () => {
    await assert.rejects(connect(async () => false), (e: any) => e instanceof Error && e.toString() === 'Error: UnknownKey' && (e as any).kind === 'ssh')
    plugin = new MockPlugin()
    russh.setBackend(plugin)
    await assert.rejects(connect(async () => {
        throw new Error('boom')
    }))
    assert.equal(plugin.callsOf('ssh_reply')[0].args.payload, false)
})

test('transports', async () => {
    const jump = new russh.NewSshChannel(12, null as any)
    assert.deepEqual((await russh.SshTransport.newSshChannel(jump)).spec, { kind: 'sshChannel', channel: 12 })
    assert.deepEqual((await russh.SshTransport.newCommand('nc', ['h', '22'])).spec, { kind: 'command', command: 'nc', args: ['h', '22'] })
    assert.deepEqual((await russh.SshTransport.newSocksProxy('p', 1080, 't', 22)).spec, { kind: 'socksProxy', proxyHost: 'p', proxyPort: 1080, targetHost: 't', targetPort: 22 })
    assert.deepEqual((await russh.SshTransport.newHttpProxy('p', 3128, 't', 22)).spec, { kind: 'httpProxy', proxyHost: 'p', proxyPort: 3128, targetHost: 't', targetPort: 22 })
})

test('banner$ and disconnect$', async () => {
    const { client, events } = await connect()
    const banners: string[] = []
    client.banner$.subscribe(b => banners.push(b))
    events.onmessage({ clientId: 7, event: 'banner', data: { message: 'hello' } })
    assert.deepEqual(banners, ['hello'])
    let disconnected = 0
    let completed = false
    client.disconnect$.subscribe({ next: () => disconnected++, complete: () => completed = true })
    events.onmessage({ clientId: 7, event: 'disconnect', data: { reason: null } })
    assert.equal(disconnected, 1)
    await tick()
    assert.ok(completed)
})

test('auth failures, success and destructed clients', async () => {
    const { client } = await connect()
    plugin.on('ssh_auth_password', () => ({ success: false, partialSuccess: false, remainingMethods: ['publickey'] }))
    const failure = await client.authenticateWithPassword('me', 'pw')
    assert.ok(!(failure instanceof russh.AuthenticatedSSHClient))
    assert.deepEqual((failure as russh.AuthFailure).remainingMethods, ['publickey'])
    assert.deepEqual(plugin.callsOf('ssh_auth_password')[0].args, { clientId: 7, username: 'me', password: 'pw' })

    plugin.on('ssh_key_parse', () => ({ keyId: 5, algorithm: 'ssh-ed25519', publicKey: KEY_INFO }))
    const key = await russh.KeyPair.parse('-----BEGIN OPENSSH PRIVATE KEY-----', 'secret')
    assert.equal(key.algorithm, 'ssh-ed25519')
    assert.deepEqual(plugin.callsOf('ssh_key_parse')[0].args, { data: '-----BEGIN OPENSSH PRIVATE KEY-----', passphrase: 'secret' })
    plugin.on('ssh_auth_publickey', () => ({ success: true, partialSuccess: false, remainingMethods: [] }))
    const auth = await client.authenticateWithKeyPair('me', key, 'sha512')
    assert.ok(auth instanceof russh.AuthenticatedSSHClient)
    assert.deepEqual(plugin.callsOf('ssh_auth_publickey')[0].args, { clientId: 7, username: 'me', keyId: 5, hashAlgorithm: 'sha512' })
    await assert.rejects(client.authenticateNone('me'), /Object has been destructed/)
})

test('key parse errors keep the npm messages', async () => {
    plugin.on('ssh_key_parse', () => {
        throw { kind: 'keys', message: 'Keys(KeyIsEncrypted)' }
    })
    await assert.rejects(russh.KeyPair.parse('x'), (e: any) => e.toString() === 'Error: Keys(KeyIsEncrypted)')
})

test('agent auth', async () => {
    const { client } = await connect()
    plugin.on('ssh_auth_agent', () => ({ success: false, partialSuccess: false, remainingMethods: ['password'] }))
    await client.authenticateWithAgent('me', { kind: 'unix-socket', path: '/tmp/agent' })
    await client.authenticateWithAgentIdentity('me', { kind: 'pageant' }, russh.parsePublicKey(PUBKEY))
    const [a, b] = plugin.callsOf('ssh_auth_agent')
    assert.deepEqual(a.args, { clientId: 7, username: 'me', agent: { kind: 'unix-socket', path: '/tmp/agent' }, publicKey: null })
    assert.deepEqual(b.args.publicKey, KEY_INFO.base64)
})

test('keyboard-interactive', async () => {
    const { client } = await connect()
    plugin.on('ssh_auth_keyboard_interactive_start', () => ({
        state: 'infoRequest',
        partialSuccess: false,
        name: 'n',
        instructions: null,
        prompts: [{ prompt: 'Password: ', echo: false }],
        remainingMethods: [],
    }))
    const state = await client.startKeyboardInteractiveAuthentication('me')
    assert.equal(state.state, 'infoRequest')
    if (state.state === 'infoRequest') {
        assert.equal(state.name, 'n')
        assert.equal(state.instructions, '')
        assert.deepEqual(state.prompts().map(p => [p.prompt, p.echo]), [['Password: ', false]])
    }
    plugin.on('ssh_auth_keyboard_interactive_respond', () => ({ state: 'failure', partialSuccess: false, prompts: [], remainingMethods: ['publickey'] }))
    const failed = await client.continueKeyboardInteractiveAuthentication(['wrong'])
    assert.deepEqual(failed, { state: 'failure', partialSuccess: false, remainingMethods: ['publickey'] })
    plugin.on('ssh_auth_keyboard_interactive_respond', () => ({ state: 'success', partialSuccess: false, prompts: [], remainingMethods: [] }))
    assert.ok(await client.continueKeyboardInteractiveAuthentication(['right']) instanceof russh.AuthenticatedSSHClient)
    assert.deepEqual(plugin.callsOf('ssh_auth_keyboard_interactive_respond')[1].args, { clientId: 7, responses: ['right'] })
})

test('channel: requests map onto plugin commands', async () => {
    const { client } = await authenticated()
    const { ch } = await channel(client)
    assert.equal(ch.id, 3)
    await ch.requestPTY('xterm-256color', { columns: 80, rows: 24, pixWidth: 0, pixHeight: 0 })
    await ch.requestShell()
    await ch.requestExec('ls')
    await ch.requestAgentForwarding()
    await ch.requestX11Forwarding({ singleConnection: false, authProtocol: 'MIT-MAGIC-COOKIE-1', authCookie: 'ab', screenNumber: 0 })
    await ch.resizePTY({ columns: 100, rows: 30, pixWidth: 1, pixHeight: 2 })
    plugin.on('ssh_channel_request_env', () => false)
    assert.equal(await ch.requestEnv('A', 'b'), false)
    const byName = (n: string): any => plugin.callsOf(n)[0].args
    assert.deepEqual(byName('ssh_channel_request_pty'), { id: 3, term: 'xterm-256color', cols: 80, rows: 24, pixWidth: 0, pixHeight: 0 })
    assert.deepEqual(byName('ssh_channel_request_exec'), { id: 3, command: 'ls' })
    assert.deepEqual(byName('ssh_channel_request_x11'), { id: 3, singleConnection: false, authProtocol: 'MIT-MAGIC-COOKIE-1', authCookie: 'ab', screenNumber: 0 })
    assert.deepEqual(byName('ssh_channel_window_change'), { id: 3, cols: 100, rows: 30, pixWidth: 1, pixHeight: 2 })
    assert.equal(plugin.callsOf('ssh_channel_request_shell').length, 1)
    assert.equal(plugin.callsOf('ssh_channel_request_agent_forwarding').length, 1)

    await ch.write(enc('hi'))
    const [w] = plugin.callsOf('stream_write')
    assert.deepEqual(w.args, enc('hi'))
    assert.deepEqual(w.options, { headers: { 'x-stream-id': '3' } })
    await ch.eof()
    await ch.close()
    assert.deepEqual(plugin.callsOf('stream_end')[0].args, { id: 3 })
    assert.deepEqual(plugin.callsOf('stream_close')[0].args, { id: 3 })
})

test('channel: writes and eof reach Rust in call order', async () => {
    const { client } = await authenticated()
    const { ch } = await channel(client)
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => release = resolve)
    plugin.on('stream_write', async (args: Uint8Array) => {
        if (dec(args) === 'slow') {
            await gate
        }
        order.push(dec(args))
    })
    plugin.on('stream_end', () => order.push('end'))
    const done = Promise.all([ch.write(enc('slow')), ch.write(enc('fast')), ch.eof()])
    await tick()
    assert.deepEqual(order, [])
    release()
    await done
    assert.deepEqual(order, ['slow', 'fast', 'end'])
})

test('channel: output is buffered until subscribed, events wait for their position', async () => {
    const { client } = await authenticated()
    const { ch, data, events } = await channel(client)
    const log: string[] = []

    data.onmessage(enc('early ').buffer)
    // Events can overtake data on IPC; these belong after byte 11 and must wait for it.
    events.onmessage({ event: 'extendedData', data: { ext: 1, data: Buffer.from('err').toString('base64') }, position: 11 })
    events.onmessage({ event: 'end', position: 11 })
    events.onmessage({ event: 'exit', data: { code: 2, signal: null, coreDumped: null, errorMessage: null }, position: 11 })
    events.onmessage({ event: 'closed', position: 11 })

    ch.data$.subscribe({ next: d => log.push(`data:${dec(d)}`), complete: () => log.push('data complete') })
    ch.extendedData$.subscribe(([ext, d]) => log.push(`ext${ext}:${dec(d)}`))
    ch.eof$.subscribe(() => log.push('eof'))
    ch.exit$.subscribe(s => log.push(`exit:${JSON.stringify(s)}`))
    ch.closed$.subscribe(() => log.push('closed'))
    assert.deepEqual(log, ['data:early '])

    data.onmessage(enc('later').buffer)
    assert.deepEqual(log, [
        'data:early ',
        'data:later',
        'ext1:err',
        'eof',
        'exit:{"code":2}',
        'closed',
        'data complete',
    ])
})

test('channel: SSH output is not acked (no per-channel flow control on the Rust side)', async () => {
    const { client } = await authenticated()
    const { ch, data } = await channel(client)
    let received = 0
    ch.data$.subscribe(d => received += d.length)
    for (let i = 0; i < 10; i++) {
        data.onmessage(new Uint8Array(64 * 1024).buffer)
    }
    data.onmessage([100, 101])
    await tick()
    assert.equal(received, 640 * 1024 + 2)
    assert.equal(plugin.callsOf('stream_ack').length, 0)
})

test('handover: hold, adopt in another window, release the original', async () => {
    const { client, events: oldEvents } = await authenticated()
    const { ch, data: oldData } = await channel(client)
    assert.equal(client.clientId, 7)

    plugin.on('stream_hold', () => 2)
    const holding = ch.hold()
    await tick()
    oldData.onmessage(new Uint8Array([104, 105]).buffer)
    await holding
    await client.hold()
    assert.deepEqual(plugin.callsOf('ssh_client_hold')[0].args, { clientId: 7 })
    assert.deepEqual(plugin.callsOf('stream_hold')[0].args, { id: 3 })

    // The other window
    let newEvents!: MockChannel, newData!: MockChannel
    plugin.on('ssh_client_attach', args => {
        newEvents = args.onEvent
        return true
    })
    plugin.on('stream_attach', args => {
        newData = args.onData
    })
    const adopted = await russh.AuthenticatedSSHClient.adopt(7)
    assert.ok(adopted)
    const shell = await adopted.adoptChannel(3)
    assert.equal(shell.id, 3)
    assert.equal(plugin.callsOf('stream_attach')[0].args.id, 3)
    const got: string[] = []
    shell.data$.subscribe(d => got.push(dec(d)))
    newData.onmessage(enc('held').buffer)
    assert.deepEqual(got, ['held'])

    let disconnected = false
    adopted.disconnect$.subscribe(() => disconnected = true)

    // The original goes quiet
    ch.release()
    client.release()
    let oldDisconnected = false
    client.disconnect$.subscribe(() => oldDisconnected = true)
    oldEvents.onmessage({ clientId: 7, event: 'disconnect', data: { reason: null } })
    newEvents.onmessage({ clientId: 7, event: 'disconnect', data: { reason: null } })
    assert.equal(oldDisconnected, false)
    assert.equal(disconnected, true)
    await shell.write(enc('x'))
    await assert.rejects(ch.write(enc('x')))
})

test('handover: resume takes the events back, adopt of a gone client is null', async () => {
    const { client, events } = await authenticated()
    plugin.on('ssh_client_attach', () => true)
    assert.equal(await client.resume(), true)
    const resumed = plugin.callsOf('ssh_client_attach')[0].args.onEvent
    assert.notEqual(resumed, events, 'a new channel: message indexes restart')
    let disconnected = false
    client.disconnect$.subscribe(() => disconnected = true)
    resumed.onmessage({ clientId: 7, event: 'disconnect', data: { reason: null } })
    assert.equal(disconnected, true)
    plugin.on('ssh_client_attach', () => false)
    assert.equal(await russh.AuthenticatedSSHClient.adopt(8), null)
})

test('NewChannel can only be taken once', () => {
    const ch = new russh.NewChannel(new russh.NewSshChannel(1, null as any))
    ch.take()
    assert.throws(() => ch.take(), /Channel already taken/)
})

test('server-opened channels and forwards', async () => {
    const { client, events } = await authenticated()
    const opened: russh.TCPChannelOpenEvent[] = []
    const x11: russh.X11ChannelOpenEvent[] = []
    const agent: russh.NewChannel[] = []
    client.tcpChannelOpen$.subscribe(e => opened.push(e))
    client.x11ChannelOpen$.subscribe(e => x11.push(e))
    client.agentChannelOpen$.subscribe(e => agent.push(e))
    events.onmessage({ clientId: 7, event: 'tcpChannelOpen', data: { channel: 21, targetAddress: '0.0.0.0', targetPort: 8080, clientAddress: '1.2.3.4', clientPort: 5555 } })
    events.onmessage({ clientId: 7, event: 'x11ChannelOpen', data: { channel: 22, clientAddress: '127.0.0.1', clientPort: 6000 } })
    events.onmessage({ clientId: 7, event: 'agentChannelOpen', data: { channel: 23 } })
    assert.equal(opened[0].targetPort, 8080)
    assert.equal(opened[0].clientAddress, '1.2.3.4')
    assert.equal(x11[0].clientPort, 6000)

    await opened[0].channel.take().bridge({ kind: 'tcp', host: 'localhost', port: 80 })
    await x11[0].channel.take().drop()
    assert.deepEqual(plugin.callsOf('ssh_channel_bridge')[0].args, { channel: 21, target: { kind: 'tcp', host: 'localhost', port: 80 } })
    assert.deepEqual(plugin.callsOf('ssh_channel_drop')[0].args, { channel: 22 })
    plugin.on('ssh_channel_activate', () => ({ id: 23 }))
    assert.equal((await client.activateChannel(agent[0])).id, 23)

    plugin.on('ssh_tcpip_forward', () => 40000)
    assert.equal(await client.forwardTCPPort('0.0.0.0', 0), 40000)
    await client.stopForwardingTCPPort('0.0.0.0', 40000)
    assert.deepEqual(plugin.callsOf('ssh_cancel_tcpip_forward')[0].args, { clientId: 7, address: '0.0.0.0', port: 40000 })

    plugin.on('ssh_open_direct_tcpip', () => ({ channel: 30 }))
    const direct = await client.openTCPForwardChannel({ addressToConnectTo: 'db', portToConnectTo: 5432, originatorAddress: '127.0.0.1', originatorPort: 0 })
    assert.equal(direct.take().id, 30)
    assert.deepEqual(plugin.callsOf('ssh_open_direct_tcpip')[0].args, { clientId: 7, addressToConnectTo: 'db', portToConnectTo: 5432, originatorAddress: '127.0.0.1', originatorPort: 0 })

    plugin.on('ssh_forward_start', () => ({ forwardId: 1, port: 1080 }))
    assert.deepEqual(await client.startForward('127.0.0.1', 0, { kind: 'dynamic' }), { forwardId: 1, port: 1080 })
    const fwd: russh.ForwardEvent[] = []
    client.forward$.subscribe(e => fwd.push(e))
    events.onmessage({ clientId: 7, event: 'forwardError', data: { forwardId: 1, message: 'nope' } })
    assert.deepEqual(fwd, [{ kind: 'error', forwardId: 1, message: 'nope' }])
    await client.stopForward(1)
    assert.deepEqual(plugin.callsOf('ssh_forward_stop')[0].args, { forwardId: 1 })
})

test('ping returns the round trip and passes the timeout', async () => {
    const { client } = await authenticated()
    plugin.on('ssh_ping', () => ({ ms: 12.5 }))
    assert.equal(await client.ping(), 12.5)
    assert.equal(await client.ping(500), 12.5)
    assert.deepEqual(plugin.callsOf('ssh_ping').map(c => c.args), [
        { clientId: 7, timeoutMs: null },
        { clientId: 7, timeoutMs: 500 },
    ])
})

test('disconnect completes open channels', async () => {
    const { client, events } = await authenticated()
    const { ch } = await channel(client)
    let completed = false
    ch.data$.subscribe({ complete: () => completed = true })
    events.onmessage({ clientId: 7, event: 'disconnect', data: { reason: 'gone' } })
    await tick()
    assert.ok(completed)
    await client.disconnect()
    assert.deepEqual(plugin.callsOf('ssh_disconnect')[0].args, { clientId: 7 })
})

test('sftp with a server command', async () => {
    const { client } = await authenticated()
    plugin.on('ssh_open_session_channel', () => ({ channel: 5 }))
    plugin.on('sftp_start', () => ({ sftpId: 10 }))
    await client.activateSFTP(await client.openSessionChannel(), '/usr/libexec/sftp-server')
    await client.activateSFTP(await client.openSessionChannel(), '')
    assert.deepEqual(plugin.callsOf('sftp_start').map(c => c.args.serverCommand), ['/usr/libexec/sftp-server', null])
})

test('sftp', async () => {
    const { client } = await authenticated()
    let sftpEvents!: MockChannel
    plugin.on('ssh_open_session_channel', () => ({ channel: 4 }))
    plugin.on('sftp_start', args => {
        assert.equal(args.channel, 4)
        assert.equal(args.serverCommand, null)
        sftpEvents = args.onEvent
        return { sftpId: 9 }
    })
    const sftp = await client.activateSFTP(await client.openSessionChannel())

    const md = { size: 5, type: 1, uid: 1000, user: null, gid: 1000, group: null, permissions: 0o100644, atime: 1, mtime: 2 }
    plugin.on('sftp_stat', () => md)
    const st = await sftp.stat('/f')
    assert.deepEqual(st, { size: 5, type: russh.SFTPFileType.File, uid: 1000, gid: 1000, permissions: 0o100644, atime: 1, mtime: 2 })
    assert.equal('user' in st, false)
    plugin.on('sftp_read_dir', () => [{ name: 'd', metadata: { ...md, type: 0 } }])
    const [entry] = await sftp.readDirectory('/')
    assert.equal(entry.metadata.type, russh.SFTPFileType.Directory)

    await sftp.chmod('/f', '755')
    await sftp.chmod('/f', 0o600)
    assert.deepEqual(plugin.callsOf('sftp_chmod').map(c => c.args.mode), [0o755, 0o600])
    await sftp.symlink('/target', '/link')
    assert.deepEqual(plugin.callsOf('sftp_symlink')[0].args, { sftpId: 9, target: '/target', linkPath: '/link' })
    await sftp.createDirectory('/d')
    await sftp.removeDirectory('/d')
    await sftp.removeFile('/f')
    await sftp.rename('/a', '/b')
    for (const cmd of ['sftp_mkdir', 'sftp_rmdir', 'sftp_unlink']) {
        assert.equal(plugin.callsOf(cmd).length, 1, cmd)
    }
    assert.deepEqual(plugin.callsOf('sftp_rename')[0].args, { sftpId: 9, src: '/a', dst: '/b' })

    plugin.on('sftp_open', () => ({ fileId: 11 }))
    const file = await sftp.open('/f', russh.OPEN_WRITE | russh.OPEN_CREATE | russh.OPEN_EXCLUSIVE)
    assert.ok(file instanceof russh.SFTPFile)
    assert.equal(plugin.callsOf('sftp_open')[0].args.mode, 2 | 8 | 0x20)
    assert.equal(plugin.callsOf('sftp_open')[0].args.permissions, null)
    await sftp.open('/g', russh.OPEN_WRITE | russh.OPEN_CREATE, 0o600)
    assert.equal(plugin.callsOf('sftp_open')[1].args.permissions, 0o600)
    await file.writeAll(enc('abc'))
    assert.deepEqual(plugin.callsOf('sftp_file_write')[0].options, { headers: { 'x-sftp-file-id': '11' } })
    plugin.on('sftp_file_read', () => enc('xyz').buffer)
    assert.equal(dec(await file.read(3)), 'xyz')
    assert.deepEqual(plugin.callsOf('sftp_file_read')[0].args, { fileId: 11, length: 3 })
    await file.read(3, 7)
    assert.deepEqual(plugin.callsOf('sftp_file_read')[1].args, { fileId: 11, length: 3, offset: 7 })
    await file.flush()
    await file.shutdown()
    assert.deepEqual(plugin.callsOf('sftp_file_close')[0].args, { fileId: 11 })

    plugin.on('sftp_readlink', () => { throw { kind: 'sftp', message: 'No such file' } })
    await assert.rejects(sftp.readlink('/x'), /No such file/)

    let closed = 0
    sftpEvents.onmessage({ event: 'closed' })
    sftp.closed$.subscribe(() => closed++)
    assert.equal(closed, 1, 'closed$ is buffered until subscribed')
})

test('agent stream', async () => {
    let data!: MockChannel, events!: MockChannel
    plugin.on('ssh_agent_connect', args => {
        data = args.onData
        events = args.onEvent
        return { id: 50 }
    })
    const agent = await russh.SSHAgentStream.connect({ kind: 'named-pipe', path: '\\\\.\\pipe\\openssh-ssh-agent' })
    assert.deepEqual(plugin.callsOf('ssh_agent_connect')[0].args.agent, { kind: 'named-pipe', path: '\\\\.\\pipe\\openssh-ssh-agent' })
    const got: string[] = []
    let done = false
    agent.data$.subscribe({ next: d => got.push(dec(d)), complete: () => done = true })
    data.onmessage(enc('reply').buffer)
    await agent.write(enc('req'))
    assert.equal(plugin.callsOf('stream_write')[0].options!.headers['x-stream-id'], '50')
    events.onmessage({ event: 'closed', position: 5 })
    assert.deepEqual(got, ['reply'])
    assert.ok(done)
    await assert.rejects(agent.write(enc('x')), /destructed/)
})

test('parsePublicKey', () => {
    const key = russh.parsePublicKey(PUBKEY)
    assert.equal(key.algorithm(), 'ssh-ed25519')
    assert.equal(key.fingerprint(), FINGERPRINT)
    assert.equal(key.base64(), KEY_INFO.base64)
    assert.deepEqual([...key.bytes()], KEY_INFO.bytes)
    assert.throws(() => russh.parsePublicKey('ssh-rsa ' + KEY_INFO.base64), /mismatch/)
    assert.throws(() => russh.parsePublicKey('garbage'))
    assert.throws(() => russh.parsePublicKey('ssh-ed25519 AAAA'), /truncated/)
})

test('sha256 matches node:crypto', () => {
    for (const len of [0, 1, 55, 56, 63, 64, 65, 1000, 4096]) {
        const data = randomBytes(len)
        assert.equal(Buffer.from(sha256(data)).toString('hex'), createHash('sha256').update(data).digest('hex'), `len ${len}`)
    }
})

test('algorithm lists and constants', () => {
    assert.ok(russh.getSupportedCiphers().includes('aes256-gcm@openssh.com'))
    assert.ok(russh.getSupportedCiphers().includes('clear'))
    assert.ok(russh.getSupportedKexAlgorithms().includes('curve25519-sha256'))
    assert.ok(russh.getSupportedKeyTypes().includes('ssh-ed25519'))
    assert.ok(russh.getSupportedMACs().includes('hmac-sha2-256'))
    assert.ok(russh.getSupportedCompressionAlgorithms().includes('none'))
    russh.getSupportedCiphers().pop()
    assert.ok(russh.getSupportedCiphers().length > 1, 'callers get copies')
    assert.deepEqual([russh.OPEN_READ, russh.OPEN_WRITE, russh.OPEN_APPEND, russh.OPEN_CREATE, russh.OPEN_TRUNCATE], [1, 2, 4, 8, 16])
    assert.equal(russh.HashAlgorithm.Sha512, 2)
    assert.equal(russh.isPageantRunning(), false)
})
