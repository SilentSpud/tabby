import { Injectable } from '@angular/core'
import { Backend, ConsoleLogger, Logger, hostPath } from 'tabby-core'
import { tauriHost } from '../host'

const MAX_LOG_SIZE = 5 * 1024 * 1024
const FLUSH_INTERVAL = 1000

function formatArg (arg: any): string {
    if (typeof arg === 'string') {
        return arg
    }
    if (arg instanceof Error) {
        return arg.stack ?? `${arg.name}: ${arg.message}`
    }
    try {
        return JSON.stringify(arg)
    } catch {
        return String(arg)
    }
}

/** Formats a line like winston's `simple` format */
export function formatLogLine (level: string, name: string, args: any[]): string {
    return `${level}: [${name}] ${args.map(formatArg).join(' ')}\n`
}

/**
 * Appends log lines to `<data dir>/log.txt` through the Backend, batched once a second.
 * The file starts over once it exceeds 5 MiB (winston kept 5 rotated files).
 */
export class LogFileWriter {
    private queue: string[] = []
    private flushing: Promise<void>|null = null
    private timer: any = null
    private pathPromise: Promise<string|null>|null = null
    private checkedSize = false

    constructor (private backend: Backend) { }

    push (line: string): void {
        this.queue.push(line)
        if (this.timer === null) {
            this.timer = setTimeout(() => {
                this.timer = null
                this.flush()
            }, FLUSH_INTERVAL)
        }
    }

    flush (): Promise<void> {
        this.flushing ??= this.doFlush().finally(() => {
            this.flushing = null
        })
        return this.flushing
    }

    private async doFlush (): Promise<void> {
        const path = await this.getPath()
        if (!path || !this.queue.length) {
            this.queue = []
            return
        }
        const data = this.queue.join('')
        this.queue = []
        try {
            let append = true
            if (!this.checkedSize) {
                this.checkedSize = true
                const stat = await this.backend.fs.stat(path).catch(() => null)
                if (stat && stat.size > MAX_LOG_SIZE) {
                    append = false
                }
            }
            await this.backend.fs.writeFile(path, data, { append })
        } catch (error) {
            console.warn('Could not write the log file:', error)
        }
    }

    private getPath (): Promise<string|null> {
        this.pathPromise ??= (async () => {
            const dir = tauriHost.appInfo?.dataDir ?? tauriHost.appInfo?.configDir ?? await this.backend.config.dir().catch(() => null)
            if (!dir) {
                return null
            }
            await this.backend.fs.mkdir(dir, { recursive: true }).catch(() => null)
            return hostPath.join(dir, 'log.txt')
        })()
        return this.pathPromise
    }
}

export class FileAndConsoleLogger extends ConsoleLogger {
    constructor (private writer: LogFileWriter, name: string) {
        super(name)
    }

    protected doLog (level: string, ...args: any[]): void {
        super.doLog(level, ...args)
        this.writer.push(formatLogLine(level, this.name, args))
    }
}

@Injectable({ providedIn: 'root' })
export class TauriLogService {
    private writer: LogFileWriter

    constructor (backend: Backend) {
        this.writer = new LogFileWriter(backend)
        window.addEventListener('beforeunload', () => this.writer.flush())
    }

    create (name: string): Logger {
        return new FileAndConsoleLogger(this.writer, name)
    }
}
