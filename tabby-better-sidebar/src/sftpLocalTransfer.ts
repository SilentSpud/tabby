import { Backend, FileDownload, FileUpload } from 'tabby-core'

/**
 * Adapters letting `SFTPSession.download()`/`.upload()` read and write a plain
 * local file.
 *
 * Those two methods take a `FileDownload`/`FileUpload`, and the only
 * implementations Tabby ships come from `PlatformService.startDownload()` and
 * `.startUpload()` — both of which pop a file picker. The edit round-trip needs
 * neither dialog: it knows exactly which temporary file it wants. Subclassing
 * rather than duck-typing is required, since `FileTransfer` is an abstract
 * class with private state, so a structurally identical object would not be
 * assignable.
 *
 * Going through `SFTPSession.upload()` rather than writing the remote file
 * directly is deliberate: it writes to `<path>.tabby-upload` first, so a
 * transfer interrupted halfway never leaves a truncated file on the server.
 *
 * Local I/O goes through `Backend.fs`: a download truncates the file on open
 * and appends each chunk, an upload reads by offset.
 */

/** Chunk size matching SFTPFileHandle.read()'s own, so neither side re-buffers. */
const CHUNK_SIZE = 256 * 1024

export class LocalFileDownload extends FileDownload {
    private opened = false

    constructor (
        private backend: Backend,
        private localPath: string,
        private name: string,
        private size: number,
        private mode: number,
    ) {
        super()
    }

    async openForWriting (): Promise<void> {
        await this.backend.fs.writeFile(this.localPath, new Uint8Array(0), { mode: this.mode & 0o7777 || undefined })
        this.opened = true
    }

    getName (): string {
        return this.name
    }

    getSize (): number {
        return this.size
    }

    /** Only the npm typings declare this on a download; the installed class has it on uploads alone. */
    getMode (): number {
        return this.mode
    }

    async write (buffer: Uint8Array): Promise<void> {
        if (!this.opened) {
            throw new Error('The local file is not open for writing')
        }
        await this.backend.fs.writeFile(this.localPath, buffer, { append: true })
        this.increaseProgress(buffer.length)
    }

    close (): void {
        this.opened = false
    }

    override cancel (): void {
        super.cancel()
        this.close()
    }
}

/**
 * A zero-byte upload, used to create an empty remote file.
 *
 * `SFTPSession` has no "create file" of its own. Handing an empty transfer to
 * `upload()` gets there through the public API instead: it opens the temp path
 * with the create flags itself, reads one empty chunk, and renames into place.
 */
export class EmptyFileUpload extends FileUpload {
    constructor (private name: string, private mode: number) {
        super()
    }

    getName (): string {
        return this.name
    }

    getSize (): number {
        return 0
    }

    getMode (): number {
        return this.mode
    }

    /** Empty on the first call: that is how upload() detects end of stream. */
    async read (): Promise<Uint8Array> {
        return new Uint8Array(0)
    }

    close (): void {
        // Nothing to release.
    }
}

export class LocalFileUpload extends FileUpload {
    private opened = false
    private offset = 0

    constructor (
        private backend: Backend,
        private localPath: string,
        private name: string,
        private size: number,
        private mode: number,
    ) {
        super()
    }

    async openForReading (): Promise<void> {
        await this.backend.fs.stat(this.localPath)
        this.opened = true
        this.offset = 0
    }

    getName (): string {
        return this.name
    }

    getSize (): number {
        return this.size
    }

    getMode (): number {
        return this.mode
    }

    /** An empty chunk is how SFTPSession.upload() detects the end of the stream. */
    async read (): Promise<Uint8Array> {
        if (!this.opened) {
            throw new Error('The local file is not open for reading')
        }
        const chunk = await this.backend.fs.readFile(this.localPath, { offset: this.offset, length: CHUNK_SIZE })
        if (chunk.length === 0) {
            return new Uint8Array(0)
        }
        this.offset += chunk.length
        this.increaseProgress(chunk.length)
        return chunk
    }

    close (): void {
        this.opened = false
    }

    override cancel (): void {
        super.cancel()
        this.close()
    }
}
