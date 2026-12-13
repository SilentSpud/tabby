import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import * as russh from '../russh'
import { SSHSession } from './ssh'

/** An authenticated session whose `activateSFTP` hands out fake channels with a controllable `closed$` */
function session (sftpServerCommand: string|null = null) {
    const s = Object.create(SSHSession.prototype) as SSHSession
    const channels: { closed: Subject<void> }[] = []
    const ssh = Object.create(russh.AuthenticatedSSHClient.prototype)
    ssh.openSessionChannel = vi.fn(async () => ({}))
    ssh.activateSFTP = vi.fn(async () => {
        const closed = new Subject<void>()
        const sftp = { closed$: closed.asObservable() }
        channels.push({ closed })
        return sftp
    })
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
    Object.assign(s, {
        ssh,
        profile: { options: { sftpServerCommand } },
        injector: { get: () => ({ create: () => logger }) },
    })
    return { s, ssh, channels }
}

describe('SSHSession.openSFTP', () => {
    it('starts SFTP with the profile\'s server command', async () => {
        const { s, ssh } = session('/usr/libexec/sftp-server')
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledWith(expect.anything(), '/usr/libexec/sftp-server')
        const plain = session()
        await plain.s.openSFTP()
        expect(plain.ssh.activateSFTP).toHaveBeenCalledWith(expect.anything(), null)
    })

    it('reuses the open SFTP channel', async () => {
        const { s, ssh } = session()
        await s.openSFTP()
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledTimes(1)
    })

    it('opens a new channel once the cached one has closed', async () => {
        const { s, ssh, channels } = session()
        await s.openSFTP()
        channels[0].closed.next()
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledTimes(2)
        // a late close of the old channel does not drop the new one
        channels[0].closed.complete()
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledTimes(2)
    })

    it('opens a new channel when the connection went away (completion only)', async () => {
        const { s, ssh, channels } = session()
        await s.openSFTP()
        channels[0].closed.complete()
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledTimes(2)
    })

    it('does not cache a channel that failed to start', async () => {
        const { s, ssh } = session()
        ssh.activateSFTP.mockRejectedValueOnce(new Error('Unable to request subsystem sftp'))
        await expect(s.openSFTP()).rejects.toThrow('Unable to request subsystem sftp')
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledTimes(2)
    })
})
