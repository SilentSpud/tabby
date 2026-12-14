import { Observable } from 'rxjs'
import { FileDownload, FileUpload, Logger, posixPath } from 'tabby-core'
import { shellQuote } from './mosh'

/** The part of `russh.Channel` SCP needs */
export interface SCPChannel {
    readonly data$: Observable<Uint8Array>
    readonly extendedData$: Observable<[number, Uint8Array]>
    readonly closed$: Observable<void>
    write (data: Uint8Array): Promise<void>
    eof (): Promise<void>
    close (): Promise<void>
}

export type SCPExec = (command: string) => Promise<SCPChannel>

/** What `scp -f` announces before it sends a file */
export interface SCPFileHeader {
    name: string
    mode: number
    size: number
}

const MAX_LINE = 64 * 1024
const HEADER = /^C([0-7]{4}) (\d+) (.+)$/
const OK = new Uint8Array([0])

export class SCPProtocolError extends Error { }

/** Buffers a channel's output for the reads the protocol makes */
class ChannelReader {
    private chunks: Uint8Array[] = []
    private waiter: (() => void)|null = null
    private ended = false
    private stderr = ''

    constructor (channel: SCPChannel) {
        const wake = () => {
            const w = this.waiter
            this.waiter = null
            w?.()
        }
        channel.data$.subscribe(d => {
            if (d.length) {
                this.chunks.push(d)
                wake()
            }
        })
        channel.extendedData$.subscribe(([ext, d]) => {
            if (ext === 1 && this.stderr.length < MAX_LINE) {
                this.stderr += new TextDecoder().decode(d)
            }
        })
        const end = () => {
            this.ended = true
            wake()
        }
        channel.closed$.subscribe({ next: end, complete: end })
    }

    /** Up to `max` bytes, at least one */
    async read (max: number): Promise<Uint8Array> {
        while (!this.chunks.length) {
            if (this.ended) {
                const message = this.stderr.trim()
                throw new SCPProtocolError(message || 'The connection closed during the transfer')
            }
            await new Promise<void>(resolve => { this.waiter = resolve })
        }
        const chunk = this.chunks[0]
        if (chunk.length <= max) {
            this.chunks.shift()
            return chunk
        }
        this.chunks[0] = chunk.subarray(max)
        return chunk.subarray(0, max)
    }

    async readByte (): Promise<number> {
        return (await this.read(1))[0]
    }

    async readLine (): Promise<string> {
        const bytes: number[] = []
        while (true) {
            const b = await this.readByte()
            if (b === 0x0a) {
                return new TextDecoder().decode(new Uint8Array(bytes))
            }
            if (bytes.length >= MAX_LINE) {
                throw new SCPProtocolError('The SCP server sent an overlong line')
            }
            bytes.push(b)
        }
    }

    /** The status byte the other side answers each step with; 1 and 2 carry a message */
    async readAck (): Promise<void> {
        const b = await this.readByte()
        if (b === 0) {
            return
        }
        if (b === 1 || b === 2) {
            throw new SCPProtocolError((await this.readLine()).trim() || 'The SCP server reported an error')
        }
        throw new SCPProtocolError(`Unexpected reply from the SCP server: ${JSON.stringify(String.fromCharCode(b) + await this.readLine().catch(() => ''))}`)
    }
}

/** Parses a `C` line, without its leading `C` byte */
export function parseSCPHeader (rest: string): SCPFileHeader|null {
    const match = HEADER.exec('C' + rest)
    if (!match) {
        return null
    }
    const size = Number(match[2])
    if (!Number.isSafeInteger(size)) {
        return null
    }
    return { mode: parseInt(match[1], 8), size, name: match[3] }
}

/** The `C` line announcing an upload: permission bits only, never setuid/setgid */
export function scpUploadHeader (name: string, mode: number, size: number): string {
    if (!name || name === '.' || name === '..' || /[/\n\0]/.test(name)) {
        throw new SCPProtocolError(`Cannot send a file named ${JSON.stringify(name)} over SCP`)
    }
    return `C${(mode & 0o777).toString(8).padStart(4, '0')} ${size} ${name}\n`
}

/**
 * File transfers over the legacy SCP protocol (`scp -t` / `scp -f` on an exec channel), for servers
 * without an SFTP subsystem. Unlike `SFTPSession.upload` an upload writes the target in place, so
 * one that fails leaves a partial file.
 */
export class SCPSession {
    constructor (private exec: SCPExec, private logger: Logger) { }

    /** Uploads into `path`; an existing directory there gets a file of the upload's name */
    async upload (path: string, transfer: FileUpload): Promise<void> {
        const name = transfer.getName()
        const size = transfer.getSize()
        const header = scpUploadHeader(name, transfer.getMode() || 0o644, size)
        this.logger.info('SCP upload into', path)
        const channel = await this.exec(`scp -t -- ${shellQuote(path)}`)
        const reader = new ChannelReader(channel)
        try {
            await reader.readAck()
            await channel.write(new TextEncoder().encode(header))
            await reader.readAck()
            let sent = 0
            while (true) {
                const chunk = await transfer.read()
                if (transfer.isCancelled()) {
                    throw new Error('Upload cancelled')
                }
                if (!chunk.length) {
                    break
                }
                sent += chunk.length
                if (sent > size) {
                    throw new Error(`${name} grew during the upload`)
                }
                await channel.write(chunk)
            }
            if (sent !== size) {
                throw new Error(`${name} shrank during the upload`)
            }
            await channel.write(OK)
            await reader.readAck()
            await channel.eof().catch(() => null)
            transfer.close()
        } catch (e) {
            transfer.setStatus(e instanceof Error ? e.message : String(e))
            transfer.cancel()
            throw e
        } finally {
            channel.close().catch(() => null)
        }
    }

    /**
     * Downloads the file at `path`. `start` gets the file's header and returns where to write it,
     * or null to give up; the resolved value is what it returned.
     */
    async download (path: string, start: (header: SCPFileHeader) => Promise<FileDownload|null>): Promise<FileDownload|null> {
        this.logger.info('SCP download of', path)
        const channel = await this.exec(`scp -f -- ${shellQuote(path)}`)
        const reader = new ChannelReader(channel)
        let transfer: FileDownload|null = null
        try {
            await channel.write(OK)
            const header = await this.readFileHeader(reader, channel)
            // The name comes from the server: keep it only if it names a file
            if (!header.name || header.name === '.' || header.name === '..' || /[/\\\0]/.test(header.name)) {
                header.name = posixPath.basename(path)
            }
            transfer = await start(header)
            if (!transfer) {
                return null
            }
            await channel.write(OK)
            let remaining = header.size
            while (remaining > 0) {
                if (transfer.isCancelled()) {
                    throw new Error('Download cancelled')
                }
                const chunk = await reader.read(remaining)
                remaining -= chunk.length
                await transfer.write(chunk)
            }
            await reader.readAck()
            await channel.write(OK)
            transfer.close()
            return transfer
        } catch (e) {
            if (transfer) {
                transfer.setStatus(e instanceof Error ? e.message : String(e))
                transfer.cancel()
            }
            throw e
        } finally {
            channel.close().catch(() => null)
        }
    }

    private async readFileHeader (reader: ChannelReader, channel: SCPChannel): Promise<SCPFileHeader> {
        while (true) {
            const kind = await reader.readByte()
            if (kind === 1 || kind === 2) {
                throw new SCPProtocolError((await reader.readLine()).trim() || 'The SCP server reported an error')
            }
            const line = await reader.readLine()
            if (kind === 0x54) {
                // `T` (times), only sent with -p: acknowledge and read on
                await channel.write(OK)
                continue
            }
            if (kind === 0x44) {
                throw new SCPProtocolError('Directories cannot be downloaded over SCP')
            }
            const header = kind === 0x43 ? parseSCPHeader(line) : null
            if (!header) {
                throw new SCPProtocolError('Unexpected reply from the SCP server')
            }
            return header
        }
    }
}
