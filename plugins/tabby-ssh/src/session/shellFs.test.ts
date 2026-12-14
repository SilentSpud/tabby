import { describe, expect, it, vi } from 'vitest'
import { ReplaySubject, Subject } from 'rxjs'
import * as russh from '../russh'
import { SSHSession } from './ssh'
import { SCPFallbackSession, ShellChannel, ShellFileSystem, parseListing, parseStatLine, shellCommand } from './shellFs'

const enc = (s: string) => new TextEncoder().encode(s)

/** A channel that prints `stdout`/`stderr` and exits with `code` */
function finished (stdout: string, code = 0, stderr = ''): ShellChannel {
    const data = new ReplaySubject<Uint8Array>()
    const extendedData = new ReplaySubject<[number, Uint8Array]>()
    const exit = new ReplaySubject<{ code?: number }>()
    const closed = new ReplaySubject<void>()
    if (stdout) {
        data.next(enc(stdout))
    }
    if (stderr) {
        extendedData.next([1, enc(stderr)])
    }
    exit.next({ code })
    closed.next()
    closed.complete()
    return {
        data$: data, extendedData$: extendedData, exit$: exit, closed$: closed,
        write: async () => undefined, eof: async () => undefined, close: async () => undefined,
    }
}

/** The arguments `shellCommand` quoted after its `sh` placeholder */
function args (command: string): string[] {
    const tail = command.slice(command.lastIndexOf("' sh ") + 5)
    return [...tail.matchAll(/'((?:[^']|'\\'')*)'|(\S+)/g)].map(m => m[1] !== undefined ? m[1].replaceAll("'\\''", "'") : m[2])
}

describe('stat output', () => {
    it('reads GNU (hex) and BSD (octal) modes', () => {
        expect(parseStatLine('x81a4 12 1700000000 1000 100')).toEqual({
            type: russh.SFTPFileType.File, size: 12, permissions: 0o100644, mtime: 1700000000, uid: 1000, gid: 100,
        })
        expect(parseStatLine('o40755 4096 1 0 0')?.type).toBe(russh.SFTPFileType.Directory)
        expect(parseStatLine('xa1ff 7 1 0 0')?.type).toBe(russh.SFTPFileType.Symlink)
        expect(parseStatLine('x2190 0 1 0 0')?.type).toBe(russh.SFTPFileType.Other)
        expect(parseStatLine('stat: cannot stat')).toBeNull()
    })

    it('splits a listing on NULs, keeping newlines in names and dropping unsafe ones', () => {
        const out = enc('x81a4 3 1 0 0\na\nb\0x41ed 0 1 0 0\nsub\0x81a4 1 1 0 0\n..\0garbage\0x81a4 1 1 0 0\nx/y\0')
        expect(parseListing(out).map(e => e.name)).toEqual(['a\nb', 'sub'])
    })

    it('passes arguments quoted, outside the script', () => {
        const command = shellCommand('exec rm -- "$1"', "it's; rm -rf ~")
        expect(command).toBe(`sh -c 'exec rm -- "$1"' sh 'it'\\''s; rm -rf ~'`)
        expect(args(command)).toEqual(["it's; rm -rf ~"])
    })
})

describe('ShellFileSystem', () => {
    it('lists, stats and reports failures', async () => {
        const commands: string[] = []
        const fs = new ShellFileSystem(async command => {
            commands.push(command)
            if (command.includes('cd --')) {
                return finished('x81a4 5 1700000000 1000 1000\nnotes.txt\0')
            }
            if (command.includes('rmdir')) {
                return finished('', 1, 'rmdir: failed to remove \'/d\': Directory not empty\n')
            }
            return finished('x41ed 4096 1 0 0\n')
        }, new Subject<void>())
        expect(await fs.readDirectory('/home/u')).toEqual([{ name: 'notes.txt', metadata: expect.objectContaining({ size: 5 }) }])
        expect(args(commands[0])).toEqual(['/home/u'])
        expect((await fs.stat('/home')).type).toBe(russh.SFTPFileType.Directory)
        await expect(fs.removeDirectory('/d')).rejects.toThrow('Directory not empty')
        await expect(fs.open()).rejects.toThrow()
    })

    it('needs scp and stat on the server', async () => {
        expect(await new ShellFileSystem(async () => finished('ok\n'), new Subject()).probe()).toBe(true)
        expect(await new ShellFileSystem(async () => finished('', 1), new Subject()).probe()).toBe(false)
    })
})

describe('SSHSession.openSFTP fallback', () => {
    function session (probe: string) {
        const s = Object.create(SSHSession.prototype) as SSHSession
        const ssh = Object.create(russh.AuthenticatedSSHClient.prototype)
        ssh.openSessionChannel = vi.fn(async () => ({}))
        ssh.activateSFTP = vi.fn(async () => { throw new Error('Unable to request subsystem sftp') })
        const notice = vi.fn()
        const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
        Object.assign(s, {
            ssh,
            profile: { options: {} },
            logger,
            willDestroy: new Subject<void>(),
            notifications: { notice },
            translate: { instant: (x: string) => x },
            injector: { get: () => ({ create: () => logger }) },
            openExecChannel: vi.fn(async () => finished(probe)),
        })
        return { s, ssh, notice }
    }

    it('browses over SCP when SFTP is missing, and stays there', async () => {
        const { s, ssh, notice } = session('ok\n')
        const sftp = await s.openSFTP()
        expect(sftp).toBeInstanceOf(SCPFallbackSession)
        expect(sftp.transport).toBe('scp')
        expect(notice).toHaveBeenCalledTimes(1)
        await s.openSFTP()
        expect(ssh.activateSFTP).toHaveBeenCalledTimes(1)
    })

    it('keeps the SFTP error when the server can\'t be browsed either', async () => {
        const { s } = session('')
        await expect(s.openSFTP()).rejects.toThrow('Unable to request subsystem sftp')
    })
})
