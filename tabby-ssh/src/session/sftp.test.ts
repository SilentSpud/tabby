import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { LogService } from 'tabby-core'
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
