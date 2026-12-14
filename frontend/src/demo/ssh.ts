/**
 * The `ssh_*` and `sftp_*` commands of the tabby-ssh plugin (crates/tabby-ssh), answered by fake
 * servers: any host connects, shells are `FakeShell`s, SFTP works on the host's in-memory tree.
 */
import { remoteHost, type Host } from './hosts'
import { FakeShell } from './shell'
import { DemoStream, bytesOf } from './streams'
import { CommandError, header, sendToChannel, type CommandHandler } from './tauri'
import { VFSError, type VNode } from './vfs'

interface Client {
    id: number
    address: string
    onEvent: unknown
    host: Host|null
    channels: Set<number>
}

interface ChannelState {
    clientId: number
    stream: DemoStream|null
    cols: number
    rows: number
    /** direct-tcpip target */
    target?: string
}

interface SftpSession {
    host: Host
    onEvent: unknown
    /** Bytes per second, for transfers that take long enough to watch */
    rate: number
}

interface OpenFile {
    session: SftpSession
    path: string
    position: number
}

const clients = new Map<number, Client>()
const channels = new Map<number, ChannelState>()
const streamChannels = new Map<number, ChannelState>()
const sftpSessions = new Map<number, SftpSession>()
const files = new Map<number, OpenFile>()
let nextId = 100

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function client (clientId: number): Client {
    const c = clients.get(clientId)
    if (!c) {
        throw new CommandError('disconnected', 'Not connected')
    }
    return c
}

function hostOf (c: Client): Host {
    c.host ??= remoteHost(c.address)
    return c.host
}

function clientEvent (c: Client, event: string, data: unknown): void {
    sendToChannel(c.onEvent, { clientId: c.id, event, data })
}

function transportAddress (spec: any): string {
    switch (spec?.kind) {
        case 'socket': return spec.address
        case 'socksProxy': case 'httpProxy': return `${spec.targetHost}:${spec.targetPort}`
        // A jump host's direct-tcpip channel to the target
        case 'sshChannel': return channels.get(spec.channel)?.target ?? 'jump-target.internal:22'
        default: return 'proxied-host.internal:22'
    }
}

function sftpError (error: unknown): never {
    if (error instanceof VFSError) {
        throw new CommandError(error.kind === 'notFound' ? 'noSuchFile' : error.kind, error.message)
    }
    throw error
}

function metadata (fs: Host['fs'], node: VNode) {
    const typeBits = node.type === 'dir' ? 0o040000 : node.type === 'symlink' ? 0o120000 : 0o100000
    return {
        size: fs.sizeOf(node),
        type: node.type === 'dir' ? 0 : node.type === 'symlink' ? 2 : 1,
        uid: node.uid,
        user: node.user,
        gid: node.gid,
        group: node.group,
        permissions: typeBits | node.mode,
        atime: Math.floor(node.mtime / 1000),
        mtime: Math.floor(node.mtime / 1000),
    }
}

function session (sftpId: number): SftpSession {
    const s = sftpSessions.get(sftpId)
    if (!s) {
        throw new CommandError('closed', 'SFTP session closed')
    }
    return s
}

/** Waits as long as moving `bytes` at the session's rate takes */
async function throttle (s: SftpSession, bytes: number): Promise<void> {
    await sleep(Math.max(4, bytes / s.rate * 1000 * (0.8 + Math.random() * 0.4)))
}

function disconnect (c: Client, reason: string|null): void {
    for (const id of c.channels) {
        const state = streamChannels.get(id)
        state?.stream?.close()
        streamChannels.delete(id)
    }
    c.channels.clear()
    clients.delete(c.id)
    clientEvent(c, 'disconnect', { reason })
}

export const sshCommands: Record<string, CommandHandler> = {
    ssh_is_pageant_running: () => false,
    ssh_agent_identities: () => [],
    ssh_agent_connect: () => {
        throw new CommandError('unsupported', 'No SSH agent in the demo')
    },
    ssh_key_parse: ({ data }) => ({
        keyId: nextId++,
        algorithm: 'ssh-ed25519',
        publicKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:demoDemoDemoDemoDemoDemoDemoDemoDemoDemo0', base64: btoa(String(data).slice(0, 32)), bytes: [] },
    }),
    ssh_key_free: () => null,

    ssh_connect: async ({ transport, onEvent }) => {
        const address = transportAddress(transport)
        await sleep(250 + Math.random() * 400)
        if (/unreachable|offline/.test(address)) {
            throw new CommandError('connectionRefused', `Connection refused (os error 111) connecting to ${address}`)
        }
        const c: Client = { id: nextId++, address, onEvent, host: null, channels: new Set() }
        clients.set(c.id, c)
        if (address.includes('bastion')) {
            setTimeout(() => clientEvent(c, 'banner', { message: 'Authorized access only. All activity is logged and reviewed.\r\n' }))
        }
        return { clientId: c.id, peerAddress: `203.0.113.${c.id % 200}` }
    },
    ssh_reply: () => null,
    ssh_ping: async ({ clientId }) => {
        if (!clients.has(clientId)) {
            throw new CommandError('notFound', `client ${clientId} not found`)
        }
        const ms = 18 + Math.random() * 12
        await sleep(ms)
        return { ms }
    },
    ssh_disconnect: ({ clientId }) => {
        const c = clients.get(clientId)
        if (c) {
            disconnect(c, null)
        }
    },
    ssh_client_hold: () => {
        throw new CommandError('unsupported', 'Connections cannot move between windows in the demo')
    },
    ssh_client_attach: () => false,

    ssh_auth_none: ({ clientId, username }) => {
        const c = client(clientId)
        c.host = remoteHost(c.address, username)
        if (c.host.needsPassword) {
            return { success: false, partialSuccess: false, remainingMethods: ['publickey', 'password', 'keyboard-interactive'] }
        }
        return { success: true, partialSuccess: false, remainingMethods: [] }
    },
    ssh_auth_password: async ({ clientId, username }) => {
        const c = client(clientId)
        c.host = remoteHost(c.address, username)
        await sleep(300)
        return { success: true, partialSuccess: false, remainingMethods: [] }
    },
    ssh_auth_publickey: ({ clientId, username }) => {
        const c = client(clientId)
        c.host = remoteHost(c.address, username)
        return { success: !c.host.needsPassword, partialSuccess: false, remainingMethods: ['password', 'keyboard-interactive'] }
    },
    ssh_auth_agent: () => ({ success: false, partialSuccess: false, remainingMethods: ['password', 'keyboard-interactive'] }),
    ssh_auth_keyboard_interactive_start: () => ({
        state: 'infoRequest',
        partialSuccess: false,
        name: '',
        instructions: '',
        prompts: [{ prompt: 'Password: ', echo: false }],
        remainingMethods: [],
    }),
    ssh_auth_keyboard_interactive_respond: () => ({ state: 'success', partialSuccess: false, prompts: [], remainingMethods: [] }),

    ssh_open_session_channel: ({ clientId }) => {
        client(clientId)
        const id = nextId++
        channels.set(id, { clientId, stream: null, cols: 80, rows: 24 })
        return { channel: id }
    },
    ssh_open_direct_tcpip: async ({ clientId, addressToConnectTo, portToConnectTo }) => {
        client(clientId)
        await sleep(30)
        const id = nextId++
        channels.set(id, { clientId, stream: null, cols: 80, rows: 24, target: `${addressToConnectTo}:${portToConnectTo}` })
        return { channel: id }
    },
    ssh_channel_activate: ({ channel, onData, onEvent }) => {
        const state = channels.get(channel)
        if (!state) {
            throw new CommandError('notFound', 'No such channel')
        }
        channels.delete(channel)
        const stream = new DemoStream(onData, onEvent)
        state.stream = stream
        streamChannels.set(stream.id, state)
        clients.get(state.clientId)?.channels.add(stream.id)
        if (state.target) {
            // A forwarded connection: answer like a small HTTP service, then hang up
            stream.endpoint = {
                input: () => {
                    const body = `Hello from ${state.target} through the demo's SSH tunnel\n`
                    stream.write(`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`)
                    setTimeout(() => stream.close(), 50)
                },
            }
        }
        return { id: stream.id }
    },
    ssh_channel_drop: ({ channel }) => {
        channels.delete(channel)
    },
    ssh_channel_bridge: ({ channel }) => {
        channels.delete(channel)
    },
    ssh_channel_request_pty: ({ id, cols, rows }) => {
        const state = streamChannels.get(id)
        if (state) {
            state.cols = cols
            state.rows = rows
        }
    },
    ssh_channel_request_shell: ({ id }) => {
        const state = streamChannels.get(id)
        const c = state && clients.get(state.clientId)
        if (!state?.stream || !c) {
            throw new CommandError('closed', 'Channel closed')
        }
        const stream = state.stream
        const host = hostOf(c)
        setTimeout(() => {
            stream.endpoint = new FakeShell(stream, {
                host,
                flavor: host.role === 'pi' ? 'zsh' : 'bash',
                banner: host.motd,
                cols: state.cols,
                rows: state.rows,
            })
        }, 60)
    },
    ssh_channel_request_exec: ({ id, command }) => {
        const state = streamChannels.get(id)
        const c = state && clients.get(state.clientId)
        if (!state?.stream || !c) {
            throw new CommandError('closed', 'Channel closed')
        }
        const host = hostOf(c)
        const stream = state.stream
        setTimeout(() => {
            if (/\benv\b|printenv/.test(command)) {
                stream.write(`USER=${host.user}\nHOME=${host.home}\nSHELL=/bin/bash\nLANG=en_US.UTF-8\n`)
            } else if (/\bpwd\b/.test(command)) {
                stream.write(`${host.home}\n`)
            } else if (/^\s*echo /.test(command)) {
                stream.write(command.replace(/^\s*echo\s+/, '').replace(/^(["'])(.*)\1$/, '$2') + '\n')
            }
            stream.event('exit', { code: 0 })
            stream.event('end')
            stream.close()
        }, 40)
    },
    ssh_channel_request_subsystem: () => null,
    ssh_channel_request_env: () => true,
    ssh_channel_request_x11: () => null,
    ssh_channel_request_agent_forwarding: () => null,
    ssh_channel_window_change: ({ id, cols, rows }) => {
        streamChannels.get(id)?.stream?.endpoint.resize?.(cols, rows)
    },
    ssh_channel_signal: () => null,

    // Remote (-R) and native forwards: accepted, nothing ever connects through them
    ssh_tcpip_forward: ({ clientId, port }) => {
        client(clientId)
        return port || 40000 + Math.floor(Math.random() * 20000)
    },
    ssh_cancel_tcpip_forward: () => null,
    ssh_forward_start: ({ clientId, bindPort }) => {
        client(clientId)
        return { forwardId: nextId++, port: bindPort || 40000 + Math.floor(Math.random() * 20000) }
    },
    ssh_forward_stop: () => null,

    sftp_start: async ({ channel, onEvent }) => {
        const state = channels.get(channel)
        const c = state && clients.get(state.clientId)
        if (!c) {
            throw new CommandError('closed', 'Channel closed')
        }
        channels.delete(channel)
        await sleep(120)
        const host = hostOf(c)
        const id = nextId++
        sftpSessions.set(id, { host, onEvent, rate: (host.role === 'pi' ? 3 : 9) * 1024 * 1024 })
        return { sftpId: id }
    },
    sftp_close: ({ sftpId }) => {
        const s = sftpSessions.get(sftpId)
        sftpSessions.delete(sftpId)
        if (s) {
            sendToChannel(s.onEvent, { event: 'closed' })
        }
    },
    sftp_read_dir: async ({ sftpId, path }) => {
        const s = session(sftpId)
        await sleep(40 + Math.random() * 80)
        try {
            return s.host.fs.list(path).map(([name, node]) => ({ name, metadata: metadata(s.host.fs, node) }))
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_stat: ({ sftpId, path }) => {
        const s = session(sftpId)
        try {
            return metadata(s.host.fs, s.host.fs.get(path))
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_lstat: ({ sftpId, path }) => {
        const s = session(sftpId)
        try {
            return metadata(s.host.fs, s.host.fs.get(path, false))
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_realpath: ({ sftpId, path }) => {
        const s = session(sftpId)
        try {
            return s.host.fs.realpath(path === '.' ? s.host.home : path)
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_readlink: ({ sftpId, path }) => {
        const node = session(sftpId).host.fs.get(path, false)
        if (node.type !== 'symlink') {
            throw new CommandError('invalidArgument', 'Not a symlink')
        }
        return node.target
    },
    sftp_symlink: ({ sftpId, target, linkPath }) => {
        try {
            session(sftpId).host.fs.symlink(target, linkPath)
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_mkdir: ({ sftpId, path }) => {
        try {
            session(sftpId).host.fs.mkdir(path)
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_rmdir: ({ sftpId, path }) => {
        try {
            session(sftpId).host.fs.remove(path)
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_unlink: ({ sftpId, path }) => {
        try {
            session(sftpId).host.fs.remove(path)
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_rename: ({ sftpId, src, dst }) => {
        try {
            session(sftpId).host.fs.rename(src, dst)
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_chmod: ({ sftpId, path, mode }) => {
        try {
            session(sftpId).host.fs.get(path).mode = mode & 0o7777
        } catch (e) {
            sftpError(e)
        }
    },
    sftp_open: ({ sftpId, path, mode, permissions }) => {
        const s = session(sftpId)
        const fs = s.host.fs
        try {
            const exists = fs.exists(path)
            // OPEN_CREATE = 8, OPEN_TRUNCATE = 0x10, OPEN_EXCLUSIVE = 0x20
            if (!exists && !(mode & 8)) {
                throw new VFSError('notFound', `No such file: ${path}`)
            }
            if (exists && mode & 0x20) {
                throw new VFSError('alreadyExists', `File exists: ${path}`)
            }
            if (!exists) {
                fs.write(path, new Uint8Array(0), { mode: permissions ?? 0o644 })
            } else if (mode & 0x10) {
                fs.truncate(path)
            }
        } catch (e) {
            sftpError(e)
        }
        const id = nextId++
        files.set(id, { session: s, path, position: mode & 4 ? fs.sizeOf(fs.get(path)) : 0 })
        return { fileId: id }
    },
    sftp_file_read: async ({ fileId, length, offset }) => {
        const file = files.get(fileId)
        if (!file) {
            throw new CommandError('closed', 'File closed')
        }
        if (offset !== undefined && offset !== null) {
            file.position = offset
        }
        const chunk = file.session.host.fs.read(file.path, file.position, length)
        file.position += chunk.length
        await throttle(file.session, chunk.length)
        return chunk
    },
    sftp_file_write: async (body, options) => {
        const file = files.get(Number(header(options, 'x-sftp-file-id')))
        if (!file) {
            throw new CommandError('closed', 'File closed')
        }
        const data = bytesOf(body)
        await throttle(file.session, data.length)
        file.session.host.fs.write(file.path, data, { offset: file.position })
        file.position += data.length
    },
    sftp_file_flush: () => null,
    sftp_file_close: ({ fileId }) => {
        files.delete(fileId)
    },
}

/** Drops every connection, as a network outage would (for trying reconnects) */
export function dropAllConnections (): void {
    for (const c of [...clients.values()]) {
        disconnect(c, 'Connection reset by peer')
    }
}
