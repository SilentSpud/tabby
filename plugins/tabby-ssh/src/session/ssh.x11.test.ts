import { describe, expect, it, vi } from 'vitest'
import * as russh from '../russh'
import { X11Socket } from './x11'
import { SSHSession } from './ssh'

/**
 * The server decides when to open an X11 channel. Without X11 forwarding
 * requested on this connection, accepting one would hand the server the local
 * X display (OpenSSH refuses these too).
 */
function session (): { s: SSHSession, channel: { close: ReturnType<typeof vi.fn> }, messages: string[] } {
    const s = Object.create(SSHSession.prototype) as SSHSession
    const channel = { close: vi.fn(async () => undefined), data$: { subscribe: vi.fn() }, closed$: { subscribe: vi.fn() } }
    const ssh = Object.create(russh.AuthenticatedSSHClient.prototype)
    ssh.activateChannel = vi.fn(async () => channel)
    const messages: string[] = []
    Object.assign(s, {
        ssh,
        logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
        config: { store: { ssh: { x11Display: 'localhost:0' } } },
        emitServiceMessage: (m: string) => messages.push(m),
    })
    return { s, channel, messages }
}

const event = { channel: {} as russh.NewChannel, clientAddress: '10.0.0.1', clientPort: 4242 }

describe('SSHSession X11 channels', () => {
    it('rejects an X11 channel the server opens without X11 forwarding being requested', async () => {
        const connect = vi.spyOn(X11Socket.prototype, 'connect')
        const { s, channel, messages } = session()
        await s.handleX11ChannelOpen(event)
        expect(connect).not.toHaveBeenCalled()
        expect(channel.close).toHaveBeenCalled()
        expect(messages.join('\n')).toMatch(/Rejected an X11 connection/)
        connect.mockRestore()
    })

    it('forwards it to the local display once a shell channel asked for X11', async () => {
        const connect = vi.spyOn(X11Socket.prototype, 'connect').mockRejectedValue(new Error('no X server here'))
        const { s, channel } = session()
        ;(s as any).x11Requested = true
        await s.handleX11ChannelOpen(event)
        expect(connect).toHaveBeenCalledWith('localhost:0')
        expect(channel.close).toHaveBeenCalled()
        connect.mockRestore()
    })
})
