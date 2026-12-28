/** A logger that tags messages with the name it was created with. */
export abstract class Logger {
    constructor (protected name: string) { }

    /** Logs at debug level. */
    debug (...args: any[]): void {
        this.doLog('debug', ...args)
    }

    /** Logs at info level. */
    info (...args: any[]): void {
        this.doLog('info', ...args)
    }

    /** Logs a warning. */
    warn (...args: any[]): void {
        this.doLog('warn', ...args)
    }

    /** Logs an error. */
    error (...args: any[]): void {
        this.doLog('error', ...args)
    }

    /** Logs at the default level. */
    log (...args: any[]): void {
        this.doLog('log', ...args)
    }

    /** Write one message; `level` is the name of a `console` method. */
    protected abstract doLog (level: string, ...args: any[]): void
}

/** A {@link Logger} writing to the web console. */
export class ConsoleLogger extends Logger {
    protected doLog (level: string, ...args: any[]): void {
        console[level](`%c[${this.name}]`, 'color: #aaa', ...args)
    }
}

/** Creates loggers; implemented by the platform adapter. */
export abstract class LogService {
    /** Return a logger tagged `name`. */
    abstract create (name: string): Logger
}
