import { Subject, Observable } from 'rxjs'
import { Injector, FileDownload, FileUpload, Logger, LogService, asPlainBytes, bytesToHex, posixPath, randomBytes } from 'tabby-core'
import * as russh from '../russh'
import { applyPermissions, destinationPermissions, publishUpload } from './sftpPublish'

// SSH_FXF_EXCL in SFTP v3. russh accepts this flag but does not export it.
const OPEN_EXCLUSIVE = 0x20

// Smaller downloads just start over; this saves them the stat a resume compares against
const RESUMABLE_SIZE = 1024 * 1024

/** A remote directory entry. `mode` holds the POSIX permission and type bits, `size` is in bytes. */
export interface SFTPFile {
    name: string
    fullPath: string
    isDirectory: boolean
    isSymlink: boolean
    mode: number
    size: number
    modified: Date
}

/** An open remote file, read in order from {@link position} */
export class SFTPFileHandle {
    /** Where the next read starts */
    get position (): number { return this._position }
    private _position = 0
    // Only a moved position is sent along: an offset drops the server-side read-ahead
    private seeked = false
    // Bumped by seek(), so a read that was in flight doesn't move the new position
    private seeks = 0

    constructor (
        private inner: russh.SFTPFile|null,
    ) { }

    /** Moves to `offset`, e.g. to resume a download after the bytes already saved */
    seek (offset: number): void {
        if (!Number.isSafeInteger(offset) || offset < 0) {
            throw new RangeError(`Invalid offset: ${offset}`)
        }
        this._position = offset
        this.seeked = true
        this.seeks++
    }

    /** Up to 256 KiB, empty at end of file. `offset`: {@link seek} there first */
    async read (offset?: number): Promise<Uint8Array> {
        if (offset !== undefined) {
            this.seek(offset)
        }
        if (!this.inner) {
            return new Uint8Array(0)
        }
        const at = this.seeked ? this._position : undefined
        const seeks = this.seeks
        this.seeked = false
        const chunk = asPlainBytes(await this.inner.read(256 * 1024, at))
        if (seeks === this.seeks) {
            this._position += chunk.length
        }
        return chunk
    }

    /** Appends at the handle's current position; rejects once closed. */
    async write (chunk: Uint8Array): Promise<void> {
        if (!this.inner) {
            throw new Error('File handle is closed')
        }
        await this.inner.writeAll(chunk)
    }

    /** Closes the remote handle; further calls do nothing. */
    async close (): Promise<void> {
        await this.inner?.shutdown()
        this.inner = null
    }
}

/** What `SFTPSession` needs of an SFTP client: `russh.SFTP`, or `ShellFileSystem` without SFTP */
export type SFTPBackend = Pick<russh.SFTP, 'closed$'|'readDirectory'|'readlink'|'stat'|'open'|'removeDirectory'|'createDirectory'|'rename'|'removeFile'|'chmod'>
    & Partial<Pick<russh.SFTP, 'realpath'>>

/** File operations on the server of an SSH connection, over SFTP or the SCP fallback. */
export class SFTPSession {
    /** `scp`: a server without SFTP, browsed with shell commands (`SCPFallbackSession`) */
    readonly transport: 'sftp'|'scp' = 'sftp'
    /** Emits when the underlying channel closes, then completes. */
    get closed$ (): Observable<void> { return this.closed }
    /** Paths this session created, changed or removed */
    get changed$ (): Observable<string> { return this.changed }
    private closed = new Subject<void>()
    protected changed = new Subject<string>()
    protected logger: Logger
    private uploads = new Map<string, Promise<void>>()

    constructor (private sftp: SFTPBackend, injector: Injector) {
        this.logger = injector.get(LogService).create('sftp')
        const onClosed = () => {
            this.closed.next()
            this.closed.complete()
        }
        // `complete` alone when the channel had already closed, or the connection went away
        sftp.closed$.subscribe({ next: onClosed, complete: onClosed })
    }

    /** Entries of directory `p`, in server order. */
    async readdir (p: string): Promise<SFTPFile[]> {
        this.logger.debug('readdir', p)
        const entries = await this.sftp.readDirectory(p)
        return entries.map(entry => this._makeFile(
            posixPath.join(p, entry.name), entry,
        ))
    }

    /** The target of the symlink at `p`, which may be relative to its directory. */
    readlink (p: string): Promise<string> {
        this.logger.debug('readlink', p)
        return this.sftp.readlink(p)
    }

    /** The canonical path, symlinks resolved; `p` itself when the backend can't tell */
    async realpath (p: string): Promise<string> {
        this.logger.debug('realpath', p)
        return this.sftp.realpath ? this.sftp.realpath(p) : p
    }

    /** Attributes of the file at `p`. */
    async stat (p: string): Promise<SFTPFile> {
        this.logger.debug('stat', p)
        const stats = await this.sftp.stat(p)
        return {
            name: posixPath.basename(p),
            fullPath: p,
            isDirectory: stats.type === russh.SFTPFileType.Directory,
            isSymlink: stats.type === russh.SFTPFileType.Symlink,
            mode: stats.permissions ?? 0,
            size: stats.size,
            modified: new Date((stats.mtime ?? 0) * 1000),
        }
    }

    /** `permissions`: what a file this creates starts with (`0o777` bits, less the server's umask) */
    async open (p: string, mode: number, permissions?: number): Promise<SFTPFileHandle> {
        this.logger.debug('open', p, mode, permissions?.toString(8))
        const handle = await this.sftp.open(p, mode, permissions)
        return new SFTPFileHandle(handle)
    }

    /** Removes an empty directory. */
    async rmdir (p: string): Promise<void> {
        await this.sftp.removeDirectory(p)
        this.changed.next(p)
    }

    /** Creates one directory. */
    async mkdir (p: string): Promise<void> {
        await this.sftp.createDirectory(p)
        this.changed.next(p)
    }

    /** Moves or renames `oldPath` to `newPath`. */
    async rename (oldPath: string, newPath: string): Promise<void> {
        this.logger.debug('rename', oldPath, newPath)
        await this.sftp.rename(oldPath, newPath)
        this.changed.next(oldPath)
        this.changed.next(newPath)
    }

    /** Removes a file. */
    async unlink (p: string): Promise<void> {
        await this.sftp.removeFile(p)
        this.changed.next(p)
    }

    /** Sets the permissions of `p`. */
    async chmod (p: string, mode: string|number): Promise<void> {
        this.logger.debug('chmod', p, mode)
        await this.sftp.chmod(p, mode)
        this.changed.next(p)
    }

    /**
     * Writes `data` into the file at `path` in place: its inode, owner and links stay. Unlike
     * `upload`, a failure midway leaves the file cut short.
     */
    async writeFile (path: string, data: Uint8Array): Promise<void> {
        this.logger.info('Writing', path)
        const handle = await this.open(path, russh.OPEN_WRITE | russh.OPEN_CREATE | russh.OPEN_TRUNCATE)
        try {
            await handle.write(data)
        } finally {
            await handle.close()
            this.changed.next(path)
        }
    }

    /**
     * Writes beside `path` and renames over it, so that an interrupted transfer never leaves a
     * partial file. That replaces a symlink at `path` and breaks hard links: see `writeFile`.
     */
    async upload (path: string, transfer: FileUpload): Promise<void> {
        // Uploads to the same path run one after another, so that the last one started wins
        const key = posixPath.normalize(path)
        const previous = this.uploads.get(key) ?? Promise.resolve()
        const current = previous.catch(() => null).then(() => this.uploadNow(path, transfer))
        this.uploads.set(key, current)
        try {
            await current
        } finally {
            if (this.uploads.get(key) === current) {
                this.uploads.delete(key)
            }
        }
    }

    private async uploadNow (path: string, transfer: FileUpload): Promise<void> {
        this.logger.info('Uploading into', path)
        const directory = posixPath.dirname(path)
        const suffix = bytesToHex(randomBytes(16))
        const tempPath = posixPath.join(directory, `.tabby-upload-${suffix}`)
        const backupPath = posixPath.join(directory, `.tabby-backup-${suffix}`)
        let handle: SFTPFileHandle | undefined = undefined
        let publishing = false
        try {
            // An overwrite keeps the permissions of the file it replaces (a private 0600 file must
            // not turn world-readable, a script must keep +x). They are requested when the upload
            // is created and set again before any data goes in, since servers apply their umask.
            const permissions = await destinationPermissions(this, path)
            handle = await this.open(tempPath, russh.OPEN_WRITE | russh.OPEN_CREATE | OPEN_EXCLUSIVE, permissions ?? undefined)
            if (permissions !== null) {
                await applyPermissions(this, tempPath, permissions, (...args) => this.logger.warn(...args))
            }
            while (true) {
                const chunk = await transfer.read()
                if (transfer.isCancelled()) {
                    throw new Error('Upload cancelled')
                }
                if (!chunk.length) {
                    break
                }
                await handle.write(chunk)
            }
            await handle.close()
            if (transfer.isCancelled()) {
                throw new Error('Upload cancelled')
            }
            publishing = true
            await publishUpload(this, tempPath, path, backupPath, (...args) => this.logger.warn(...args))
            transfer.close()
        } catch (e) {
            if (handle && !publishing) {
                await handle.close().catch(() => null)
                await this.unlink(tempPath).catch(() => null)
            }
            transfer.setStatus(e instanceof Error ? e.message : String(e))
            transfer.cancel()
            throw e
        }
    }

    /**
     * Writes `path` into `transfer`, after the bytes it already holds. One that fails or is
     * cancelled gets a `resume`.
     */
    async download (path: string, transfer: FileDownload): Promise<void> {
        const origin = transfer.getSize() >= RESUMABLE_SIZE ? await this.stat(path).catch(() => null) : null
        await this.downloadFrom(path, transfer, origin)
    }

    /** `origin`: the remote file as the first attempt found it */
    private async downloadFrom (path: string, transfer: FileDownload, origin: SFTPFile|null): Promise<void> {
        let offset = transfer.getStartOffset()
        this.logger.info('Downloading', path, offset ? `from ${offset}` : '')
        let handle: SFTPFileHandle|undefined
        try {
            handle = await this.open(path, russh.OPEN_READ)
            while (true) {
                if (transfer.isCancelled()) {
                    throw new Error('Download cancelled')
                }
                const chunk = await handle.read(offset || undefined)
                offset = 0
                if (!chunk.length) {
                    break
                }
                await transfer.write(chunk)
            }
            transfer.close()
            handle.close().catch(() => null)
        } catch (e) {
            handle?.close().catch(() => null)
            transfer.setStatus(e instanceof Error ? e.message : String(e))
            transfer.cancel()
            if (origin) {
                transfer.resume = () => this.resumeDownload(path, transfer, origin)
            }
            throw e
        }
    }

    /** Continues after what `previous` wrote if the remote file is unchanged, else starts over */
    private async resumeDownload (path: string, previous: FileDownload, origin: SFTPFile): Promise<void> {
        previous.resume = null
        const now = await this.stat(path)
        const unchanged = now.size === origin.size && now.modified.getTime() === origin.modified.getTime()
        const next = await previous.reopen(now.size, unchanged)
        if (next) {
            await this.downloadFrom(path, next, unchanged ? origin : now)
        }
    }

    private _makeFile (p: string, entry: russh.SFTPDirectoryEntry): SFTPFile {
        return {
            fullPath: p,
            name: posixPath.basename(p),
            isDirectory: entry.metadata.type === russh.SFTPFileType.Directory,
            isSymlink: entry.metadata.type === russh.SFTPFileType.Symlink,
            mode: entry.metadata.permissions ?? 0,
            size: entry.metadata.size,
            modified: new Date((entry.metadata.mtime ?? 0) * 1000),
        }
    }
}
