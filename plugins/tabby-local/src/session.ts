import type { Injector } from 'tabby-core'
import { Subscription } from 'rxjs'
import { HostAppService, ConfigService, WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, isWindowsBuild, Platform, BootstrapData, BOOTSTRAP_DATA, LogService, Backend, PtyStream, bytesToString, stringToBytes, hostInfo } from 'tabby-core'
import { BaseSession, isLocalCWDHost } from 'tabby-terminal'
import { SessionOptions, ChildProcess } from './api'
import { getEnvironment, substituteEnv } from './environment'
import { resolveGuestCWD } from './wslPath'
import { isDirectory } from './util'
import { guessWindowsCWD } from './windowsCWD'


function mergeEnv (...envs: Record<string, string>[]): Record<string, string> {
    const result: Record<string, string> = {}
    const keyMap: Record<string, string> = {}
    for (const env of envs) {
        for (const [key, value] of Object.entries(env)) {
            const lookup = key.toLowerCase()
            keyMap[lookup] ??= key
            result[keyMap[lookup]] = value
        }
    }
    return result
}

/** @hidden */
export class Session extends BaseSession {
    private pty: PtyStream|null = null
    private ptyClosed = false
    private pauseAfterExit = false
    private guessedCWD: string|null = null
    private initialCWD: string|null = null
    private baseEnv: Record<string, string> = {}
    private config: ConfigService
    private hostApp: HostAppService
    private bootstrapData: BootstrapData
    private backend: Backend
    private ptySubscriptions: Subscription[] = []
    /** Windows: the ConPTY the shell was spawned on, unknown for a restored one */
    conpty?: PtyStream['conpty']

    constructor (
        injector: Injector,
    ) {
        super(injector.get(LogService).create('local'))
        this.config = injector.get(ConfigService)
        this.hostApp = injector.get(HostAppService)
        this.backend = injector.get(Backend)
        this.bootstrapData = injector.get(BOOTSTRAP_DATA)

        let hostname: string|null = null
        this.backend.system.osInfo().then(info => hostname = info.hostname, () => null)
        this.oscProcessor.acceptCWDHost = host => isLocalCWDHost(host, hostname)
    }

    async start (options: SessionOptions): Promise<void> {
        let pty: PtyStream|null = null

        this.baseEnv = await getEnvironment(
            this.backend,
            this.hostApp.platform === Platform.Windows && this.config.store.terminal.windowsRefreshEnvironment,
        )

        if (options.restoreFromPTYID) {
            pty = await this.backend.streams.restorePty(options.restoreFromPTYID)
            options.restoreFromPTYID = null
        }

        if (!pty) {
            let env = mergeEnv(
                this.baseEnv,
                {
                    COLORTERM: 'truecolor',
                    TERM: 'xterm-256color',
                    TERM_PROGRAM: 'Tabby',
                },
                substituteEnv(options.env, this.baseEnv),
                this.config.store.terminal.environment || {},
            )

            if (this.hostApp.platform === Platform.Windows && this.config.store.terminal.setComSpec) {
                env = mergeEnv(env, { COMSPEC: this.bootstrapData.executable })
            }

            delete env['']

            if (this.hostApp.platform === Platform.macOS && !this.baseEnv.LC_ALL) {
                const locale = this.baseEnv.LC_CTYPE ?? 'en_US.UTF-8'
                Object.assign(env, {
                    LANG: locale,
                    LC_ALL: locale,
                    LC_MESSAGES: locale,
                    LC_NUMERIC: locale,
                    LC_COLLATE: locale,
                    LC_MONETARY: locale,
                })
            }

            // resolveGuestCWD maps a POSIX cwd reported by a guest shell (WSL) onto its
            // Windows-visible path before we validate it.
            const explicitCWD = await this.usableCWD(resolveGuestCWD(options.cwd, options.fsBase))

            // A shell that knows how to start in its own home directory (WSL's `--cd ~`) only gets
            // to do so when we have no working directory for it - those args outrank the cwd below.
            const args = explicitCWD ? options.args : [...options.args, ...options.homeDirArgs]

            const cwd = explicitCWD ?? await this.usableCWD(this.baseEnv.HOME ?? (hostInfo.homedir || null))

            const ptyOptions = {
                command: options.command,
                args,
                cwd,
                env,
                cols: options.width ?? 80,
                rows: options.height ?? 30,
                // The bundled ConPTY passes VT mouse tracking through to fullscreen TUIs,
                // which the one built into Windows swallows. It needs Windows 10 2004+.
                useConptyDll: this.config.store.terminal.useConPTY && isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED),
                elevated: options.elevated ?? false,
            }

            try {
                try {
                    pty = await this.backend.streams.openPty(ptyOptions)
                } catch (error) {
                    if (!ptyOptions.useConptyDll) {
                        throw error
                    }
                    // A missing or blocked conpty.dll must not cost the user their terminal
                    this.logger.warn('Bundled ConPTY failed, retrying with the built-in one:', error)
                    pty = await this.backend.streams.openPty({ ...ptyOptions, useConptyDll: false })
                }
            } catch (error) {
                this.logger.error('Could not spawn the shell:', error)
                const detail = cwd ? `${error.message} (working directory: ${cwd})` : error.message
                this.emitOutput(stringToBytes(`\r\nCould not start ${options.command}:\r\n${detail}\r\n`))
                return
            }

            this.guessedCWD = cwd ?? null
        }

        this.pty = pty
        this.conpty = pty.conpty

        // Give the shell a moment to start before asking for its cwd
        setTimeout(async () => {
            this.initialCWD = await this.getWorkingDirectory()
        }, 2000)

        this.open = true

        this.ptySubscriptions.push(pty.output$.subscribe(data => {
            this.emitOutput(data)
            // Held back while a middleware or the terminal's parser is behind (backpressure)
            this.ackOutput(pty!, data.length)
            if (this.hostApp.platform === Platform.Windows) {
                this.guessWindowsCWD(bytesToString(data))
            }
        }))

        this.ptySubscriptions.push(pty.events$.subscribe(event => {
            if (event.event === 'exit') {
                if (this.pauseAfterExit) {
                    return
                } else if (this.open) {
                    this.destroy()
                }
            } else if (event.event === 'error') {
                this.logger.error('PTY error:', event.data?.message)
            } else if (event.event === 'closed') {
                this.ptyClosed = true
                if (this.pauseAfterExit) {
                    this.emitOutput(stringToBytes('\r\nPress any key to close\r\n'))
                } else if (this.open) {
                    this.destroy()
                }
            }
        }))

        this.pauseAfterExit = options.pauseAfterExit

        this.destroyed$.subscribe(() => {
            for (const s of this.ptySubscriptions) {
                s.unsubscribe()
            }
            this.ptySubscriptions = []
        })
    }

    getID (): string|null {
        return this.pty?.restoreToken ?? null
    }

    async hold (): Promise<void> {
        if (!this.pty?.hold) {
            throw new Error('This session cannot move to another window')
        }
        await this.pty.hold()
    }

    async resume (): Promise<void> {
        await this.pty?.resume?.()
    }

    protected releaseResources (): void {
        for (const s of this.ptySubscriptions) {
            s.unsubscribe()
        }
        this.ptySubscriptions = []
        this.pty?.release?.()
        this.pty = null
    }

    resize (columns: number, rows: number): void {
        this.pty?.resize(columns, rows).catch(error => this.logger.warn('Resize failed:', error))
    }

    write (data: Uint8Array): void {
        if (this.ptyClosed) {
            this.destroy()
        }
        if (this.open) {
            this.pty?.write(data).catch(error => this.logger.warn('Write failed:', error))
        }
    }

    kill (signal?: string): void {
        this.pty?.kill(signal).catch(error => this.logger.warn('Kill failed:', error))
    }

    async getChildProcesses (): Promise<ChildProcess[]> {
        try {
            return await this.pty?.getChildProcesses() ?? []
        } catch (error) {
            this.logger.warn('Could not list child processes:', error)
            return []
        }
    }

    async gracefullyKillProcess (): Promise<void> {
        if (this.hostApp.platform === Platform.Windows) {
            this.kill()
        } else {
            await new Promise<void>((resolve) => {
                this.kill('SIGTERM')
                setTimeout(() => {
                    if (!this.ptyClosed) {
                        // still alive
                        this.kill('SIGKILL')
                    }
                    resolve()
                }, 500)
            })
        }
    }

    supportsWorkingDirectory (): boolean {
        return !!(this.initialCWD ?? this.reportedCWD ?? this.guessedCWD)
    }

    async getWorkingDirectory (): Promise<string|null> {
        if (this.reportedCWD) {
            return this.reportedCWD
        }
        let cwd: string|null = null
        try {
            cwd = await this.pty?.getCwd() ?? null
        } catch (exc) {
            console.info('Could not read working directory:', exc)
        }

        const windir = this.baseEnv.WINDIR ?? this.baseEnv.windir
        if (this.hostApp.platform === Platform.Windows && (cwd === this.initialCWD || cwd === windir)) {
            // shell doesn't truly change its process' CWD
            cwd = null
        }

        cwd = cwd || this.guessedCWD

        if (!await isDirectory(this.backend, cwd)) {
            return null
        }
        return cwd
    }

    private async usableCWD (path?: string|null): Promise<string|undefined> {
        if (!path) {
            return undefined
        }
        if (!await isDirectory(this.backend, path)) {
            console.warn('Ignoring invalid CWD:', path)
            return undefined
        }
        return path
    }

    private async guessWindowsCWD (data: string): Promise<void> {
        // Also matches file paths (an echoed `D:\tools\7z.exe`), useless as a CWD and
        // breaking process spawning once inherited by another tab
        const guess = guessWindowsCWD(data)
        if (!guess) {
            return
        }
        if (await isDirectory(this.backend, guess)) {
            this.guessedCWD = guess
        }
    }
}
