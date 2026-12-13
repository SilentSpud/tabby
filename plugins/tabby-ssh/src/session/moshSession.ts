import { Observable, Subject, Subscription } from 'rxjs'
import { Backend, ConfigService, HostAppService, Injector, LogService, Platform, PtyStream, TranslateService, WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, _, isWindowsBuild } from 'tabby-core'
import { BaseSession, InputProcessor } from 'tabby-terminal'
import { SSHProfile } from '../api'
import * as russh from '../russh'
import { SSHSession } from './ssh'
import {
    DEFAULT_MOSH_CLIENT, MoshConnectInfo, buildMoshServerCommand, findExecutable, hasUTF8Locale, moshClientSpawn,
    moshLocaleVariables, parseMoshConnect, parseSSHConnectionAddress, redactMoshOutput,
} from './mosh'

const BOOTSTRAP_TIMEOUT = 30000
/** mosh-server's parent exits right after printing; this covers a child holding the channel open */
const CONNECT_GRACE = 3000

/** Runs `mosh-client` in a local pty, after starting `mosh-server` over the SSH connection */
export class SSHMoshSession extends BaseSession {
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    private serviceMessage = new Subject<string>()
    private pty: PtyStream|null = null
    private ptySubscriptions: Subscription[] = []
    private backend: Backend
    private hostApp: HostAppService
    private config: ConfigService
    private translate: TranslateService

    constructor (
        injector: Injector,
        private ssh: SSHSession,
        private profile: SSHProfile,
    ) {
        super(injector.get(LogService).create(`mosh-${profile.options.host}`))
        this.backend = injector.get(Backend)
        this.hostApp = injector.get(HostAppService)
        this.config = injector.get(ConfigService)
        this.translate = injector.get(TranslateService)
        this.middleware.push(new InputProcessor(profile.options.input))
    }

    async start (size: { columns: number, rows: number }): Promise<void> {
        const windows = this.hostApp.platform === Platform.Windows
        const baseEnv = await this.backend.system.envVars()
        // Looked up first so a missing client doesn't leave a mosh-server waiting on the host
        const client = await findExecutable(this.profile.options.moshClient?.trim() || DEFAULT_MOSH_CLIENT, {
            platform: windows ? 'windows' : 'other',
            env: baseEnv,
            isFile: async path => {
                try {
                    return (await this.backend.fs.stat(path)).isFile
                } catch {
                    return false
                }
            },
        })
        if (!client) {
            throw new Error(this.missingClientMessage())
        }

        // Held only for the bootstrap: mosh doesn't need the SSH connection afterwards
        this.ssh.ref()
        let address: string|null
        let info: MoshConnectInfo
        try {
            this.emitServiceMessage(this.translate.instant(_('Starting mosh-server')))
            const output = await this.runBootstrap(moshLocaleVariables(baseEnv))
            const parsed = parseMoshConnect(output)
            if (!parsed) {
                const detail = redactMoshOutput(output)
                throw new Error(this.translate.instant(_('mosh-server did not start: {detail}'), {
                    detail: detail || this.translate.instant(_('no output')),
                }))
            }
            info = parsed
            const connection = this.ssh.ssh instanceof russh.AuthenticatedSSHClient ? this.ssh.ssh : null
            // The address SSH reached, else (jump host, proxy) the server's own, as mosh's script does
            address = connection?.peerAddress ?? parseSSHConnectionAddress(output)
        } finally {
            this.ssh.unref()
        }
        if (!address) {
            throw new Error(this.translate.instant(_('Could not tell which address mosh-server is listening on')))
        }

        const spawn = moshClientSpawn(client, address, info, {
            ...baseEnv,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
            TERM_PROGRAM: 'Tabby',
            // mosh-client refuses to start without a UTF-8 locale, which GUI apps often don't get
            ...hasUTF8Locale(baseEnv) ? {} : { LANG: this.hostApp.platform === Platform.macOS ? 'en_US.UTF-8' : 'C.UTF-8' },
        })
        this.logger.info(`Starting ${client} for ${address}:${info.port}`)
        const options = {
            command: spawn.command,
            args: spawn.args,
            env: spawn.env,
            cols: size.columns,
            rows: size.rows,
            useConptyDll: windows && this.config.store.terminal.useConPTY && isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED),
        }
        let pty: PtyStream
        try {
            pty = await this.backend.streams.openPty(options)
        } catch (error) {
            if (!options.useConptyDll) {
                throw error
            }
            pty = await this.backend.streams.openPty({ ...options, useConptyDll: false })
        }
        this.pty = pty
        this.open = true

        this.ptySubscriptions.push(pty.output$.subscribe(data => {
            this.emitOutput(data)
            this.ackOutput(pty, data.length)
        }))
        this.ptySubscriptions.push(pty.events$.subscribe(event => {
            if (event.event === 'error') {
                this.logger.error('PTY error:', event.data?.message)
            } else if ((event.event === 'exit' || event.event === 'closed') && this.open) {
                this.destroy()
            }
        }))
    }

    private runBootstrap (locale: string[]): Promise<string> {
        const command = buildMoshServerCommand({
            server: this.profile.options.moshServer,
            command: this.profile.options.remoteCommand,
            locale,
        })
        return new Promise<string>((resolve, reject) => {
            const decoder = new TextDecoder()
            let output = ''
            const subscriptions: Subscription[] = []
            let grace: ReturnType<typeof setTimeout>|undefined
            const finish = (error?: Error) => {
                clearTimeout(timeout)
                clearTimeout(grace)
                subscriptions.forEach(s => s.unsubscribe())
                if (error) {
                    reject(error)
                } else {
                    resolve(output)
                }
            }
            const timeout = setTimeout(() => finish(new Error(this.translate.instant(_('mosh-server did not answer in time')))), BOOTSTRAP_TIMEOUT)
            const append = (data: Uint8Array) => {
                output += decoder.decode(data, { stream: true })
                if (grace === undefined && parseMoshConnect(output)) {
                    grace = setTimeout(() => finish(), CONNECT_GRACE)
                }
            }
            this.ssh.openExecChannel(command).then(channel => {
                subscriptions.push(channel.data$.subscribe(append))
                subscriptions.push(channel.extendedData$.subscribe(([, data]) => append(data)))
                subscriptions.push(channel.closed$.subscribe(() => finish()))
            }, error => finish(error))
        })
    }

    private missingClientMessage (): string {
        const configured = this.profile.options.moshClient?.trim()
        const message = configured
            ? this.translate.instant(_('mosh-client was not found at {path}.'), { path: configured })
            : this.translate.instant(_('mosh-client was not found in PATH.'))
        let hint: string
        switch (this.hostApp.platform) {
            case Platform.Windows:
                hint = this.translate.instant(_('Install mosh from MSYS2 (pacman -S mosh) or Cygwin and set the mosh-client path in the profile, e.g. C:\\msys64\\usr\\bin\\mosh-client.exe.'))
                break
            case Platform.macOS:
                hint = this.translate.instant(_('Install it with Homebrew (brew install mosh) or MacPorts.'))
                break
            default:
                hint = this.translate.instant(_('Install your distribution\'s mosh package.'))
        }
        return `${message} ${hint}`
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
    }

    resize (columns: number, rows: number): void {
        this.pty?.resize(columns, rows).catch(error => this.logger.warn('Resize failed:', error))
    }

    write (data: Uint8Array): void {
        if (this.open) {
            this.pty?.write(data).catch(error => this.logger.warn('Write failed:', error))
        }
    }

    kill (signal?: string): void {
        this.pty?.kill(signal).catch(error => this.logger.warn('Kill failed:', error))
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill()
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }

    async destroy (): Promise<void> {
        this.ptySubscriptions.forEach(s => s.unsubscribe())
        this.ptySubscriptions = []
        this.serviceMessage.complete()
        const pty = this.pty
        this.pty = null
        await pty?.kill().catch(() => null)
        await super.destroy()
    }
}
