import { Observable } from 'rxjs'
import { FileDownload, FileUpload, Injector } from 'tabby-core'
import * as russh from '../russh'
import { shellQuote } from './mosh'
import { SCPChannel, SCPSession } from './scp'
import { SFTPBackend, SFTPSession } from './sftp'

/** An exec channel, with the command's exit status */
export interface ShellChannel extends SCPChannel {
    readonly exit$: Observable<{ code?: number, signal?: string }>
}

export type ShellExec = (command: string) => Promise<ShellChannel>

export interface ShellResult {
    code: number|null
    stdout: Uint8Array
    stderr: string
}

/** A directory listing is the biggest output; anything past this is not a listing */
const MAX_OUTPUT = 64 * 1024 * 1024

// GNU and BusyBox `stat -c` print the mode in hex (`%f`), BSD `stat -f` in octal (`%Op`). `$1` is
// `-L` to follow a symlink, or empty
const STAT_FUNCTION = `if stat -c %f / >/dev/null 2>&1; then
  s() { stat $1 -c 'x%f %s %Y %u %g' -- "$2"; }
else
  s() { stat $1 -f 'o%Op %z %m %u %g' -- "$2"; }
fi`

// One record per entry: the stat line, then the name up to a NUL (names can hold newlines)
const LIST_SCRIPT = `cd -- "$1" || exit 1
${STAT_FUNCTION}
for f in .[!.]* ..?* *; do
  if [ -e "$f" ] || [ -L "$f" ]; then
    s '' "$f" && printf '%s\\000' "$f"
  fi
done
exit 0`

const STAT_SCRIPT = `${STAT_FUNCTION}
s -L "$1"`

// Like SFTP, a rename never replaces what is already there
const RENAME_SCRIPT = `if [ -e "$2" ] || [ -L "$2" ]; then echo "$2 already exists" >&2; exit 1; fi
exec mv -- "$1" "$2"`

/** `sh -c` with the arguments passed separately, so the login shell's syntax doesn't matter */
export function shellCommand (script: string, ...args: string[]): string {
    return ['sh', '-c', shellQuote(script), 'sh', ...args.map(shellQuote)].join(' ')
}

/** Parses one `s` line: `x81a4 12 1700000000 1000 1000` (hex mode) or `o100644 …` (octal) */
export function parseStatLine (line: string): russh.SFTPMetadata|null {
    const match = /^([xo])([0-9a-fA-F]+) (\d+) (\d+) (\d+) (\d+)$/.exec(line.trim())
    if (!match) {
        return null
    }
    const mode = parseInt(match[2], match[1] === 'x' ? 16 : 8)
    if (Number.isNaN(mode)) {
        return null
    }
    const format = mode & 0o170000
    return {
        type: format === 0o040000
            ? russh.SFTPFileType.Directory
            : format === 0o120000
                ? russh.SFTPFileType.Symlink
                : format === 0o100000 ? russh.SFTPFileType.File : russh.SFTPFileType.Other,
        size: Number(match[3]),
        permissions: mode,
        mtime: Number(match[4]),
        uid: Number(match[5]),
        gid: Number(match[6]),
    }
}

/** Parses the listing script's output; records that don't parse are skipped */
export function parseListing (output: Uint8Array): russh.SFTPDirectoryEntry[] {
    const entries: russh.SFTPDirectoryEntry[] = []
    for (const record of new TextDecoder().decode(output).split('\0')) {
        const newline = record.indexOf('\n')
        if (newline < 0) {
            continue
        }
        const metadata = parseStatLine(record.slice(0, newline))
        const name = record.slice(newline + 1)
        if (metadata && name && name !== '.' && name !== '..' && !name.includes('/')) {
            entries.push({ name, metadata })
        }
    }
    return entries
}

/** Runs a command to its end */
export async function runShell (exec: ShellExec, command: string): Promise<ShellResult> {
    const channel = await exec(command)
    const stdout: Uint8Array[] = []
    let total = 0
    let stderr = ''
    let code: number|null = null
    try {
        await new Promise<void>((resolve, reject) => {
            channel.data$.subscribe(d => {
                total += d.length
                if (total > MAX_OUTPUT) {
                    reject(new Error('The command printed too much'))
                    return
                }
                stdout.push(d)
            })
            channel.extendedData$.subscribe(([ext, d]) => {
                if (ext === 1 && stderr.length < 64 * 1024) {
                    stderr += new TextDecoder().decode(d)
                }
            })
            channel.exit$.subscribe(s => { code = s.code ?? null })
            channel.closed$.subscribe({ next: () => resolve(), complete: () => resolve() })
            channel.eof().catch(() => null)
        })
    } finally {
        channel.close().catch(() => null)
    }
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of stdout) {
        out.set(chunk, offset)
        offset += chunk.length
    }
    return { code, stdout: out, stderr: stderr.trim() }
}

/**
 * File operations as shell commands on exec channels, for servers without an SFTP subsystem.
 * Transfers go over SCP (`SCPFallbackSession`); there is no random access (`open`).
 */
export class ShellFileSystem implements SFTPBackend {
    constructor (private exec: ShellExec, readonly closed$: Observable<void>) { }

    /** Whether the server has what this needs: a POSIX shell, `stat` and `scp` */
    async probe (): Promise<boolean> {
        const result = await runShell(this.exec, shellCommand('command -v scp >/dev/null && command -v stat >/dev/null && echo ok'))
        return result.code === 0 && new TextDecoder().decode(result.stdout).trim() === 'ok'
    }

    private async run (script: string, ...args: string[]): Promise<Uint8Array> {
        const result = await runShell(this.exec, shellCommand(script, ...args))
        if (result.code !== 0) {
            throw new Error(result.stderr || `Command failed with exit code ${result.code ?? 'unknown'}`)
        }
        return result.stdout
    }

    async readDirectory (path: string): Promise<russh.SFTPDirectoryEntry[]> {
        return parseListing(await this.run(LIST_SCRIPT, path))
    }

    async stat (path: string): Promise<russh.SFTPMetadata> {
        const metadata = parseStatLine(new TextDecoder().decode(await this.run(STAT_SCRIPT, path)))
        if (!metadata) {
            throw new Error(`Could not read the attributes of ${path}`)
        }
        return metadata
    }

    async readlink (path: string): Promise<string> {
        return new TextDecoder().decode(await this.run('exec readlink -- "$1"', path)).replace(/\n$/, '')
    }

    async createDirectory (path: string): Promise<void> {
        await this.run('exec mkdir -- "$1"', path)
    }

    async removeDirectory (path: string): Promise<void> {
        await this.run('exec rmdir -- "$1"', path)
    }

    async removeFile (path: string): Promise<void> {
        await this.run('exec rm -- "$1"', path)
    }

    async rename (src: string, dst: string): Promise<void> {
        await this.run(RENAME_SCRIPT, src, dst)
    }

    async chmod (path: string, mode: string|number): Promise<void> {
        const bits = (typeof mode === 'string' ? parseInt(mode, 8) : mode) & 0o7777
        await this.run('exec chmod "$1" -- "$2"', bits.toString(8), path)
    }

    async open (): Promise<russh.SFTPFile> {
        throw new Error('Files cannot be opened without SFTP')
    }
}

/** An `SFTPSession` over `ShellFileSystem`, with transfers over SCP */
export class SCPFallbackSession extends SFTPSession {
    readonly transport = 'scp'
    private scp: SCPSession

    constructor (fs: ShellFileSystem, exec: ShellExec, injector: Injector) {
        super(fs, injector)
        this.scp = new SCPSession(exec, this.logger)
    }

    async upload (path: string, transfer: FileUpload): Promise<void> {
        await this.scp.upload(path, transfer)
        this.changed.next(path)
    }

    /** SCP can't resume: a failed download gets no `resume` */
    async download (path: string, transfer: FileDownload): Promise<void> {
        await this.scp.download(path, async () => transfer)
    }
}
