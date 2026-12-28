import { FileDownload, FileUpload, posixPath } from 'tabby-core'
import type { SFTPSession } from './session/sftp'

/** Larger files are left to Download and an external editor */
export const MAX_EDIT_SIZE = 5 * 1024 * 1024

export type SFTPEditErrorReason = 'too-large' | 'binary'

export class SFTPEditError extends Error {
    constructor (readonly reason: SFTPEditErrorReason, message: string) {
        super(message)
    }
}

/** Collects a download in memory, refusing more than `limit` bytes */
export class MemoryDownload extends FileDownload {
    private chunks: Uint8Array[] = []
    private received = 0

    constructor (private name: string, private size: number, private limit = MAX_EDIT_SIZE) {
        super()
    }

    getName (): string { return this.name }
    getSize (): number { return this.size }
    close (): void { }

    async write (buffer: Uint8Array): Promise<void> {
        this.received += buffer.length
        // The listing's size can be stale: the file may have grown since
        if (this.received > this.limit) {
            throw new SFTPEditError('too-large', `${this.name} is larger than ${this.limit} bytes`)
        }
        this.chunks.push(buffer.slice())
        this.increaseProgress(buffer.length)
    }

    bytes (): Uint8Array {
        const result = new Uint8Array(this.received)
        let offset = 0
        for (const chunk of this.chunks) {
            result.set(chunk, offset)
            offset += chunk.length
        }
        return result
    }
}

export class MemoryUpload extends FileUpload {
    private done = false

    constructor (private name: string, private data: Uint8Array) {
        super()
    }

    getName (): string { return this.name }
    getSize (): number { return this.data.length }
    getMode (): number { return 0o644 }
    close (): void { }

    async read (): Promise<Uint8Array> {
        if (this.done) {
            return new Uint8Array(0)
        }
        this.done = true
        this.increaseProgress(this.data.length)
        return this.data
    }
}

/** UTF-8 text, or an {@link SFTPEditError} for NUL bytes and invalid UTF-8 */
export function decodeText (name: string, bytes: Uint8Array): string {
    if (bytes.includes(0)) {
        throw new SFTPEditError('binary', `${name} is a binary file`)
    }
    try {
        // A BOM stays in the text, so that saving writes it back
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        throw new SFTPEditError('binary', `${name} is not UTF-8 text`)
    }
}

type EditSession = Pick<SFTPSession, 'transport'|'stat'|'download'|'upload'|'realpath'|'writeFile'>

export async function readRemoteText (sftp: EditSession, path: string, size: number): Promise<string> {
    const name = posixPath.basename(path)
    if (size > MAX_EDIT_SIZE) {
        throw new SFTPEditError('too-large', `${name} is larger than ${MAX_EDIT_SIZE} bytes`)
    }
    const download = new MemoryDownload(name, size)
    await sftp.download(path, download)
    return decodeText(name, download.bytes())
}

/** The file's text as the server has it now; null when it is gone or no longer editable text */
export async function readCurrentText (sftp: EditSession, path: string): Promise<string|null> {
    const file = await sftp.stat(path).catch(() => null)
    if (!file || file.isDirectory) {
        return null
    }
    try {
        return await readRemoteText(sftp, path, file.size)
    } catch (error) {
        if (error instanceof SFTPEditError) {
            return null
        }
        throw error
    }
}

/**
 * Writes into the file itself, at its resolved path: a rename over it would turn a symlink into a
 * copy, break hard links, take the file's owner and need a writable directory.
 */
export async function writeRemoteText (sftp: EditSession, path: string, text: string): Promise<void> {
    const data = new TextEncoder().encode(text)
    if (sftp.transport === 'scp') {
        // `scp -t` writes in place and follows symlinks already; there is no `open` without SFTP
        await sftp.upload(path, new MemoryUpload(posixPath.basename(path), data))
        return
    }
    // Opening the path follows a symlink too, so a link realpath can't resolve is still written through
    await sftp.writeFile(await sftp.realpath(path).catch(() => path), data)
}
