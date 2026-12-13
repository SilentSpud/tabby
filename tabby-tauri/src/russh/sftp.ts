import { Observable } from 'rxjs'
import { call, channel, SFTP_FILE_ID_HEADER, toBytes } from './backend'
import { BufferedSubject, Destructible } from './helpers'
import type { ClientEventInterface } from './events'

/** npm russh's `SftpFileType` (a `const enum` there; usable the same way). */
export const SFTPFileType = {
    Directory: 0,
    File: 1,
    Symlink: 2,
    Other: 3,
} as const
export type SFTPFileType = typeof SFTPFileType[keyof typeof SFTPFileType]

export const OPEN_READ = 1
export const OPEN_WRITE = 2
export const OPEN_APPEND = 4
export const OPEN_CREATE = 8
export const OPEN_TRUNCATE = 0x10
/** Extra: `SSH_FXF_EXCL` (npm russh accepted it but did not export it). */
export const OPEN_EXCLUSIVE = 0x20

export interface SFTPMetadata {
    size: number
    type: SFTPFileType
    uid?: number
    user?: string
    gid?: number
    group?: string
    /** Full `st_mode`, including the file type bits. */
    permissions?: number
    atime?: number
    mtime?: number
}

export interface SFTPDirectoryEntry {
    name: string
    metadata: SFTPMetadata
}

type RawMetadata = { [K in keyof SFTPMetadata]: SFTPMetadata[K] | null }

function metadata (raw: RawMetadata): SFTPMetadata {
    const out: any = {}
    for (const [k, v] of Object.entries(raw)) {
        if (v !== null && v !== undefined) {
            out[k] = v
        }
    }
    return out as SFTPMetadata
}

/** npm russh's native `SftpFile` (exported as `SFTPFile`). */
export class SFTPFile {
    constructor (readonly fileId: number) { }

    /** Up to `n` bytes; empty at end of file. `offset` jumps there first and drops the read-ahead. */
    async read (n: number, offset?: number): Promise<Uint8Array> {
        const args = offset === undefined ? { fileId: this.fileId, length: n } : { fileId: this.fileId, length: n, offset }
        return toBytes(await call<ArrayBuffer | number[]>('sftp_file_read', args))
    }

    async writeAll (data: Uint8Array): Promise<void> {
        await call('sftp_file_write', data, { headers: { [SFTP_FILE_ID_HEADER]: String(this.fileId) } })
    }

    async flush (): Promise<void> {
        await call('sftp_file_flush', { fileId: this.fileId })
    }

    /** Closes the handle. */
    async shutdown (): Promise<void> {
        await call('sftp_file_close', { fileId: this.fileId })
    }
}

/** npm russh's native `SftpChannel`. */
export class SftpChannel {
    private constructor (readonly sftpId: number, readonly closed: BufferedSubject<void>) { }

    /** `serverCommand` runs that SFTP server with exec in place of the `sftp` subsystem */
    static async start (pendingChannel: number, events: ClientEventInterface, serverCommand?: string|null): Promise<SftpChannel> {
        const closed = new BufferedSubject<void>()
        const tracked = { complete: () => closed.complete() }
        const onEvent = channel<{ event: 'closed' }>(e => {
            if (e.event === 'closed') {
                closed.next()
                closed.complete()
                events.untrack(tracked)
            }
        })
        events.track(tracked)
        try {
            const { sftpId } = await call<{ sftpId: number }>('sftp_start', { channel: pendingChannel, serverCommand: serverCommand || null, onEvent })
            return new SftpChannel(sftpId, closed)
        } catch (e) {
            events.untrack(tracked)
            throw e
        }
    }

    private call<T = void> (command: string, args: Record<string, unknown> = {}): Promise<T> {
        return call<T>(command, { sftpId: this.sftpId, ...args })
    }

    async readDir (path: string): Promise<SFTPDirectoryEntry[]> {
        const entries = await this.call<{ name: string, metadata: RawMetadata }[]>('sftp_read_dir', { path })
        return entries.map(e => ({ name: e.name, metadata: metadata(e.metadata) }))
    }

    async stat (path: string): Promise<SFTPMetadata> {
        return metadata(await this.call<RawMetadata>('sftp_stat', { path }))
    }

    async lstat (path: string): Promise<SFTPMetadata> {
        return metadata(await this.call<RawMetadata>('sftp_lstat', { path }))
    }

    async createDir (path: string): Promise<void> {
        await this.call('sftp_mkdir', { path })
    }

    async readlink (path: string): Promise<string> {
        return this.call<string>('sftp_readlink', { path })
    }

    async symlink (target: string, linkPath: string): Promise<void> {
        await this.call('sftp_symlink', { target, linkPath })
    }

    async realpath (path: string): Promise<string> {
        return this.call<string>('sftp_realpath', { path })
    }

    async rename (src: string, dst: string): Promise<void> {
        await this.call('sftp_rename', { src, dst })
    }

    async chmod (path: string, mode: number): Promise<void> {
        await this.call('sftp_chmod', { path, mode })
    }

    async removeDir (path: string): Promise<void> {
        await this.call('sftp_rmdir', { path })
    }

    async removeFile (path: string): Promise<void> {
        await this.call('sftp_unlink', { path })
    }

    async close (): Promise<void> {
        await this.call('sftp_close')
    }

    /** `permissions`: see [[SFTP.open]]. */
    async open (path: string, mode: number, permissions?: number): Promise<SFTPFile> {
        const { fileId } = await this.call<{ fileId: number }>('sftp_open', { path, mode, permissions: permissions ?? null })
        return new SFTPFile(fileId)
    }
}

export class SFTP extends Destructible {
    readonly closed$: Observable<void>

    constructor (private inner: SftpChannel, _events?: ClientEventInterface) {
        super()
        this.closed$ = inner.closed.observable
    }

    async createDirectory (path: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.createDir(path)
    }

    async removeDirectory (path: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.removeDir(path)
    }

    async removeFile (path: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.removeFile(path)
    }

    async readlink (path: string): Promise<string> {
        this.assertNotDestructed()
        return this.inner.readlink(path)
    }

    /** Extra: creates `linkPath` pointing at `target`. */
    async symlink (target: string, linkPath: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.symlink(target, linkPath)
    }

    /** Extra: canonical absolute path (every component must exist). */
    async realpath (path: string): Promise<string> {
        this.assertNotDestructed()
        return this.inner.realpath(path)
    }

    async rename (src: string, dst: string): Promise<void> {
        this.assertNotDestructed()
        await this.inner.rename(src, dst)
    }

    /** Unlike npm russh, every field is filled in (it lost all but `type` and `size`). */
    async stat (path: string): Promise<SFTPMetadata> {
        this.assertNotDestructed()
        return this.inner.stat(path)
    }

    /** Extra: like `stat` but does not follow a final symlink. */
    async lstat (path: string): Promise<SFTPMetadata> {
        this.assertNotDestructed()
        return this.inner.lstat(path)
    }

    async readDirectory (path: string): Promise<SFTPDirectoryEntry[]> {
        this.assertNotDestructed()
        return this.inner.readDir(path)
    }

    /** `mode` as a number or an octal string (`'644'`). */
    async chmod (path: string, mode: string | number): Promise<void> {
        this.assertNotDestructed()
        await this.inner.chmod(path, typeof mode === 'string' ? parseInt(mode, 8) : mode)
    }

    async close (): Promise<void> {
        await this.inner.close()
    }

    /**
     * `mode`: `OPEN_*` flags. Extra: `permissions`, when given, are the permission bits (`0o777`
     * only) a file this creates starts with, less the server's umask.
     */
    async open (path: string, mode: number, permissions?: number): Promise<SFTPFile> {
        return this.inner.open(path, mode, permissions)
    }
}
