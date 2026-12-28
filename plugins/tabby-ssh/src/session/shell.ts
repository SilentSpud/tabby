import { Observable, Subject } from 'rxjs'
import stripAnsi from 'strip-ansi'
import { Injector, LogService, asPlainBytes, stringToBytes } from 'tabby-core'
import { BaseSession, UTF8SplitterMiddleware, InputProcessor } from 'tabby-terminal'
import { SSHSession } from './ssh'
import { openShellChannelForProfile } from './shellChannel'
import { SSHProfile } from '../api'
import * as russh from '../russh'


/** The `BaseSession` of an SSH tab: a shell channel on an {@link SSHSession}. */
export class SSHShellSession extends BaseSession {
    shell?: russh.Channel
    /** Connection and session notices for the tab to print, as opposed to remote output. */
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    private serviceMessage = new Subject<string>()
    /** `null` once the shell is being torn down */
    private ssh: SSHSession|null
    private writing: Promise<void> = Promise.resolve()

    constructor (
        injector: Injector,
        ssh: SSHSession,
        private profile: SSHProfile,
    ) {
        super(injector.get(LogService).create(`ssh-shell-${profile.options.host}-${profile.options.port}`))
        this.ssh = ssh
        this.setLoginScriptsOptions(this.profile.options)
        this.ssh.serviceMessage$.subscribe(m => this.serviceMessage.next(m))
        this.middleware.push(new UTF8SplitterMiddleware())
        this.middleware.push(new InputProcessor(profile.options.input))
    }

    /** Opens the shell channel, runs the unconditional login scripts and changes to the profile's `cwd`. */
    async start (): Promise<void> {
        if (!this.ssh) {
            throw new Error('SSH session not set')
        }

        this.ssh.ref()
        this.ssh.willDestroy$.subscribe(() => {
            this.destroy()
        })

        this.logger.debug('Opening shell')

        try {
            this.shell = await openShellChannelForProfile(this.ssh, this.profile)
        } catch (err) {
            if (err.toString().includes('Unable to request X11')) {
                this.emitServiceMessage('    Make sure `xauth` is installed on the remote side')
            }
            throw new Error(`Remote rejected opening a shell channel: ${err}`, { cause: err })
        }

        this.open = true
        this.logger.debug('Shell open')

        this.loginScriptProcessor?.executeUnconditionalScripts()

        this.watchShell(this.shell)

        // Must run after the output subscriptions above are wired, otherwise the
        // command echo and anything the remote prints in response is dropped.
        // With a remote command the `cd` would land on that command's stdin
        if (this.profile.options.cwd && !this.profile.options.remoteCommand?.trim()) {
            this.changeInitialDirectory(this.profile.options.cwd)
        }
    }

    /** Continues a shell channel another window held, on a connection {@link SSHSession.adopt} took over */
    async adopt (streamId: number): Promise<void> {
        if (!this.ssh || !(this.ssh.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('SSH session not set')
        }
        this.ssh.ref()
        this.ssh.willDestroy$.subscribe(() => {
            this.destroy()
        })
        this.shell = await this.ssh.ssh.adoptChannel(streamId)
        this.open = true
        this.watchShell(this.shell)
    }

    async hold (): Promise<void> {
        if (!this.shell) {
            throw new Error('No shell')
        }
        await this.shell.hold()
    }

    async resume (): Promise<void> {
        await this.shell?.resume()
    }

    protected releaseResources (): void {
        this.shell?.release()
        this.shell = undefined
        this.ssh = null
    }

    private watchShell (shell: russh.Channel): void {
        shell.data$.subscribe(data => {
            this.emitOutput(asPlainBytes(data))
        })

        shell.eof$.subscribe(() => {
            this.logger.info('Shell session ended (EOF)')
            if (this.open) {
                this.destroy()
            }
        })

        // The server is not required to send CHANNEL_EOF before CHANNEL_CLOSE -
        // whether it does is timing-dependent (e.g. when a `sudo` child process
        // delays the pty EOF), so rely on the channel close as well, otherwise
        // the session sometimes stays open after the remote shell has exited.
        shell.closed$.subscribe(() => {
            this.logger.info('Shell session ended (channel closed)')
            if (this.open) {
                this.destroy()
            }
        })
    }

    /** Publishes a notice on {@link serviceMessage$} and logs it. */
    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    /** Resizes the remote pseudo terminal. */
    resize (columns: number, rows: number): void {
        if (!this.shell || !this.ssh) {
            return
        }
        this.shell.resizePTY({
            columns,
            rows,
            pixHeight: 0,
            pixWidth: 0,
        }).catch(error => {
            if (this.ssh) {
                this.logger.error('Could not resize SSH shell', error)
            }
        })
    }

    /** Sends input to the shell channel, keeping the order of calls. */
    write (data: Uint8Array): void {
        const shell = this.shell
        if (!shell) {
            return
        }
        // Each native write is its own async task; unless chained they can
        // reach the channel out of order (corrupts ZMODEM uploads).
        this.writing = this.writing
            .then(() => shell.write(new Uint8Array(data)))
            .catch(error => this.logger.debug('Shell write failed', error))
    }

    /** Does nothing: no signal is sent, and the channel goes away with {@link destroy}. */
    kill (_signal?: string): void {
        // this.shell?.signal(signal ?? 'TERM')
    }

    /** Releases this shell's reference on the connection, which closes with its last user. */
    async destroy (): Promise<void> {
        // unref() can destroy the SSH session, whose willDestroy$ calls back into here
        const ssh = this.ssh
        if (!ssh) {
            return
        }
        this.ssh = null
        this.logger.debug('Closing shell')
        this.serviceMessage.complete()
        this.kill()
        ssh.unref()
        await super.destroy()
    }

    /** Always empty: remote processes are not listed. */
    async getChildProcesses (): Promise<any[]> {
        return []
    }

    /** Calls {@link kill}, which does nothing for SSH. */
    async gracefullyKillProcess (): Promise<void> {
        this.kill('TERM')
    }

    private changeInitialDirectory (dir: string): void {
        // The leading space keeps the command out of shell history on shells with HISTCONTROL=ignorespace
        this.write(stringToBytes(` cd -- '${dir.replace(/'/g, `'\\''`)}'\n`))
    }

    /** True once the remote shell has reported its directory. */
    supportsWorkingDirectory (): boolean {
        return !!this.reportedCWD
    }

    /** The directory the remote shell last reported, or null. */
    async getWorkingDirectory (): Promise<string|null> {
        return this.reportedCWD ?? null
    }
}
