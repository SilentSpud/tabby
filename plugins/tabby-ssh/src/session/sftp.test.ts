import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { FileDownload, LogService } from 'tabby-core'
import * as russh from '../russh'
import { SFTPSession } from './sftp'

/** A server with one existing file: `/d/key`, 0600; renames over an existing file fail, as in OpenSSH */
function fakeSftp (options: { chmodFails?: boolean } = {}) {
    const files = new Map<string, number>([['/d/key', 0o100600]])
    const calls: string[] = []
    const sftp = {
        closed$: new Subject<void>().asObservable(),
        stat: vi.fn(async (path: string) => {
            const mode = files.get(path)
            if (mode === undefined) {
                throw new Error('No such file')
            }
            return { type: russh.SFTPFileType.File, size: 0, permissions: mode }
        }),
        open: vi.fn(async (path: string, _flags: number, permissions?: number) => {
            calls.push(`open ${path} ${permissions?.toString(8)}`)
            files.set(path, 0o100000 | (permissions ?? 0o644))
            return { writeAll: async () => undefined, shutdown: async () => undefined }
        }),
        chmod: vi.fn(async (path: string, mode: number) => {
            calls.push(`chmod ${path} ${mode.toString(8)}`)
            if (options.chmodFails) {
                throw new Error('Permission denied')
            }
        }),
        rename: vi.fn(async (from: string, to: string) => {
            if (files.has(to)) {
                throw new Error('Failure')
            }
            files.set(to, files.get(from)!)
            files.delete(from)
        }),
        removeFile: vi.fn(async (path: string) => { files.delete(path) }),
        readDirectory: vi.fn(async () => []),
    }
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
    const injector = { get: (token: unknown) => token === LogService ? { create: () => logger } : null }
    const session = new SFTPSession(sftp as any, injector as any)
    return { session, sftp, calls, logger }
}

function upload () {
    const chunks = [new Uint8Array([1, 2, 3])]
    return {
        read: async () => chunks.shift() ?? new Uint8Array(0),
        isCancelled: () => false,
        close: vi.fn(),
        cancel: vi.fn(),
        setStatus: vi.fn(),
    }
}

describe('SFTPSession.upload', () => {
    it('gives an overwrite the permissions of the file it replaces', async () => {
        const { session, calls } = fakeSftp()
        const transfer = upload()
        await session.upload('/d/key', transfer as any)
        expect(transfer.close).toHaveBeenCalled()
        expect(calls[0]).toMatch(/^open \/d\/\.tabby-upload-[0-9a-f]+ 600$/)
        expect(calls[1]).toMatch(/^chmod \/d\/\.tabby-upload-[0-9a-f]+ 600$/)
    })

    it('leaves a new file to the server default', async () => {
        const { session, calls } = fakeSftp()
        await session.upload('/d/new', upload() as any)
        expect(calls).toHaveLength(1)
        expect(calls[0]).toMatch(/^open \/d\/\.tabby-upload-[0-9a-f]+ undefined$/)
    })

    it('still uploads when the server refuses chmod', async () => {
        const { session, logger } = fakeSftp({ chmodFails: true })
        const transfer = upload()
        await session.upload('/d/key', transfer as any)
        expect(transfer.close).toHaveBeenCalled()
        expect(transfer.cancel).not.toHaveBeenCalled()
        expect(logger.warn).toHaveBeenCalled()
    })
})

/** A destination in memory, shared by the transfers `reopen()` starts */
class MemoryDownload extends FileDownload {
    constructor (public dest: { chunks: Uint8Array[] }, private size: number, private start = 0, public cancelAfterWrites = Infinity) {
        super()
        this.startAt(start)
    }

    getName (): string { return 'big' }
    getSize (): number { return this.size }
    getStartOffset (): number { return this.start }
    close (): void { }

    async write (chunk: Uint8Array): Promise<void> {
        this.dest.chunks.push(chunk)
        this.increaseProgress(chunk.length)
        if (--this.cancelAfterWrites <= 0) {
            this.cancel()
        }
    }

    async reopen (size: number, append: boolean): Promise<FileDownload> {
        const held = append ? this.bytes().length : 0
        const start = held < size ? held : 0
        if (!start) {
            this.dest.chunks = []
        }
        return new MemoryDownload(this.dest, size, start)
    }

    bytes (): Uint8Array {
        return new Uint8Array(this.dest.chunks.flatMap(c => [...c]))
    }
}

/** `/big`, served 256 KiB a read; `failAtRead` makes that read (1-based, over all handles) fail once */
function remoteFile (size: number, failAtRead = 0) {
    const remote = { data: new Uint8Array(size).map((_, i) => i * 31 % 251), mtime: 1000 }
    let reads = 0
    const offsets: (number|undefined)[] = []
    const closed = vi.fn(async () => undefined)
    const sftp = {
        closed$: new Subject<void>().asObservable(),
        stat: vi.fn(async () => ({ type: russh.SFTPFileType.File, size: remote.data.length, mtime: remote.mtime, permissions: 0o100644 })),
        open: vi.fn(async () => {
            let position = 0
            return {
                read: async (n: number, offset?: number) => {
                    offsets.push(offset)
                    if (++reads === failAtRead) {
                        throw new Error('Connection lost')
                    }
                    position = offset ?? position
                    const chunk = remote.data.slice(position, position + n)
                    position += chunk.length
                    return chunk
                },
                shutdown: closed,
            }
        }),
    }
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
    const injector = { get: (token: unknown) => token === LogService ? { create: () => logger } : null }
    return { session: new SFTPSession(sftp as any, injector as any), remote, offsets, sftp, closed }
}

describe('SFTPSession.download', () => {
    const MiB = 1024 * 1024

    it('resumes after the bytes already written when the remote file is unchanged', async () => {
        const { session, remote, offsets } = remoteFile(3 * MiB, 3)
        const transfer = new MemoryDownload({ chunks: [] }, 3 * MiB)
        await expect(session.download('/big', transfer)).rejects.toThrow('Connection lost')
        expect(transfer.isCancelled()).toBe(true)
        expect(transfer.bytes().length).toBe(512 * 1024)

        offsets.length = 0
        await transfer.resume!()
        expect(transfer.resume).toBeNull()
        expect(offsets[0]).toBe(512 * 1024)
        expect(offsets.slice(1).every(o => o === undefined)).toBe(true)
        expect(transfer.bytes()).toEqual(remote.data)
    })

    it('starts over when the remote file changed meanwhile', async () => {
        const { session, remote, offsets } = remoteFile(2 * MiB, 2)
        const transfer = new MemoryDownload({ chunks: [] }, 2 * MiB)
        await expect(session.download('/big', transfer)).rejects.toThrow()
        remote.mtime++
        offsets.length = 0
        await transfer.resume!()
        expect(offsets[0]).toBeUndefined()
        expect(transfer.bytes()).toEqual(remote.data)
    })

    it('stops reading once cancelled, and can resume from there', async () => {
        const { session, remote, offsets, closed } = remoteFile(2 * MiB)
        const transfer = new MemoryDownload({ chunks: [] }, 2 * MiB, 0, 2)
        await expect(session.download('/big', transfer)).rejects.toThrow('Download cancelled')
        expect(offsets).toHaveLength(2)
        expect(closed).toHaveBeenCalled()
        await transfer.resume!()
        expect(transfer.bytes()).toEqual(remote.data)
    })

    it('does not offer a resume for a small file', async () => {
        const { session, sftp } = remoteFile(1000, 1)
        const transfer = new MemoryDownload({ chunks: [] }, 1000)
        await expect(session.download('/big', transfer)).rejects.toThrow()
        expect(sftp.stat).not.toHaveBeenCalled()
        expect(transfer.resume).toBeNull()
    })
})

describe('SFTPFileHandle.seek (Eugeny/tabby#11974)', () => {
    it('reads on from the offset, sending it with the first read only', async () => {
        const { session, remote, offsets } = remoteFile(600 * 1024)
        const handle = await session.open('/big', russh.OPEN_READ)
        handle.seek(500 * 1024)
        expect(handle.position).toBe(500 * 1024)
        expect(await handle.read()).toEqual(remote.data.slice(500 * 1024))
        expect(handle.position).toBe(600 * 1024)
        expect((await handle.read()).length).toBe(0)
        expect(offsets).toEqual([500 * 1024, undefined])
    })

    it('counts sequential reads and takes an offset per read', async () => {
        const { session, remote, offsets } = remoteFile(300 * 1024)
        const handle = await session.open('/big', russh.OPEN_READ)
        await handle.read()
        expect(handle.position).toBe(256 * 1024)
        expect(await handle.read(10)).toEqual(remote.data.slice(10, 10 + 256 * 1024))
        expect(offsets).toEqual([undefined, 10])
    })

    it('keeps a seek made while a read was in flight', async () => {
        const { session, remote, offsets } = remoteFile(300 * 1024)
        const handle = await session.open('/big', russh.OPEN_READ)
        const first = handle.read()
        handle.seek(10)
        await first
        expect(handle.position).toBe(10)
        expect(await handle.read()).toEqual(remote.data.slice(10, 10 + 256 * 1024))
        expect(offsets).toEqual([undefined, 10])
    })

    it('refuses an offset that is not a byte position', async () => {
        const { session } = remoteFile(10)
        const handle = await session.open('/big', russh.OPEN_READ)
        expect(() => handle.seek(-1)).toThrow(RangeError)
        expect(() => handle.seek(1.5)).toThrow(RangeError)
    })
})
