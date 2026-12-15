import colors from 'ansi-colors'
import { _, GetRecoveryTokenOptions, Injectable, ProfileStartupService, TabView, Injector, ModalService, Platform, PromptModal, PromptModalProps, PromptResult, RecoveryToken, TabCloseContext, TabCloseResult, TabTransfer, Version, posixPath } from 'tabby-core'
import { ConnectableTerminalTabComponent } from 'tabby-terminal'
import { SSHService } from '../services/ssh.service'
import { KeyboardInteractivePrompt, SSHSession, SSHSessionTransferState } from '../session/ssh'
import { SSHPortForwardingModal } from './sshPortForwardingModal.component'
import { SSHTabView } from './sshTab.view'
import { SSHProfile } from '../api'
import { SSHShellSession } from '../session/shell'
import { SSHMoshSession } from '../session/moshSession'
import { SSHMultiplexerService } from '../services/sshMultiplexer.service'

/** A connected SSH tab on its way to another window */
export interface SSHTabTransferState {
    session: SSHSessionTransferState
    shellStreamId: number
}

/**
 * An SSH terminal tab. View: [[SSHTabView]].
 * @hidden
 */
@Injectable()
export class SSHTabComponent extends ConnectableTerminalTabComponent<SSHProfile> {
    static view: TabView = SSHTabView as TabView
    static hostTag = 'ssh-tab'

    sshSession: SSHSession|null = null
    session: SSHShellSession|SSHMoshSession|null = null
    sftpPath = '/'
    /** Set when the tab moved here from another window: carry on with its connection */
    sshTransfer: SSHTabTransferState|null = null

    private sshState = new Version('ssh-tab')
    private _sftpPanelVisible = false
    private _activeKIPrompt: KeyboardInteractivePrompt|null = null
    private _reconnectDialogMessage: string|null = null
    /** Why the last (re)connect failed, shown by the reconnect dialog */
    private lastConnectError: string|null = null
    /** Set when setupOneSession reused a multiplexed connection, the only failure worth a fresh retry */
    private reusedSession = false

    get sftpPanelVisible (): boolean { this.sshState.track(); return this._sftpPanelVisible }
    set sftpPanelVisible (value: boolean) { this._sftpPanelVisible = value; this.sshState.bump() }
    get activeKIPrompt (): KeyboardInteractivePrompt|null { this.sshState.track(); return this._activeKIPrompt }
    set activeKIPrompt (value: KeyboardInteractivePrompt|null) { this._activeKIPrompt = value; this.sshState.bump() }
    /** The reconnect dialog's text; null while the dialog is hidden */
    get reconnectDialogMessage (): string|null { this.sshState.track(); return this._reconnectDialogMessage }
    set reconnectDialogMessage (value: string|null) { this._reconnectDialogMessage = value; this.sshState.bump() }

    constructor (
        injector: Injector,
        public ssh: SSHService,
        private modals: ModalService,
        private sshMultiplexer: SSHMultiplexerService,
        private startup: ProfileStartupService,
    ) {
        super(injector)
        this.enableToolbar = true
        this.sessionChanged$.subscribe(() => {
            this.activeKIPrompt = null
        })
    }

    /** `host`, or `host:port` off the default port, as listed in `terminal.clipboardWriteAllowedHosts` */
    protected getClipboardWriteHost (): string|null {
        const options = this.profile.options
        if (!options.host) {
            return null
        }
        const host = options.host.toLowerCase()
        return options.port && options.port !== 22 ? `${host}:${options.port}` : host
    }

    ngAfterViewInit (): void {
        (super['ngAfterViewInit'] as (() => void)|undefined)?.call(this)
        const host = this.hostElement
        if (host) {
            // Solid delegates the panel's own onClick to the document, so its
            // stopPropagation() comes too late for this native listener
            const listener = (event: MouseEvent) => {
                if (!(event.target as Element|null)?.closest?.('.sftp-panel-container')) {
                    this.onClick()
                }
            }
            host.addEventListener('click', listener)
            this.destroyed$.subscribe(() => host.removeEventListener('click', listener))
        }
    }

    onInit (): void {
        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'home':
                    this.sendUserInput('\x1bOH')
                    break
                case 'end':
                    this.sendUserInput('\x1bOF')
                    break
            }
        })

        super.onInit()
    }

    async setupOneSession (injector: Injector, profile: SSHProfile, multiplex = true): Promise<SSHSession> {
        let waiting = false
        const prepared = await this.sshMultiplexer.prepareSession(injector, profile, {
            multiplex,
            connectJumpHost: (jumpProfile, jumpMultiplex) => {
                if (waiting) {
                    waiting = false
                    this.stopSpinner()
                }
                return this.setupOneSession(this.injector, jumpProfile, jumpMultiplex)
            },
            onJumpChannelError: (err, jumpProfile) => {
                // A failure on a reused connection is retried on a fresh one first
                if (!multiplex || !this.reusedSession) {
                    this.notifications.error(
                        this.translate.instant(_('Could not set up port forward on {host}'), { host: jumpProfile.name }),
                        String(err),
                    )
                }
            },
            onWaitingForJumpHost: jumpProfile => {
                const text = this.translate.instant(_('Waiting for jump host {name}'), { name: jumpProfile.name })
                this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` ${text}\r\n`)
                this.startSpinner(text)
                waiting = true
            },
        }).finally(() => {
            if (waiting) {
                this.stopSpinner()
            }
        })
        const session = prepared.session
        if (prepared.reused) {
            this.reusedSession = true
        }

        this.attachSSHSessionHandlers(session)

        if (!session.open) {
            this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` Connecting to ${session.profile.name}\r\n`)

            this.startSpinner(this.translate.instant(_('Connecting')))

            // Only this tab has the session until it is connected. `complete` also fires if the tab is closed already.
            const starting = session
            const tabSubscription = this.destroyed$.subscribe({ complete: () => void starting.destroy() })
            try {
                await this.sshMultiplexer.startSession(session)
            } finally {
                tabSubscription.unsubscribe()
                this.stopSpinner()
            }
        } else {
            // Not awaited: a slow bind must not keep the shell from taking its connection reference
            void session.applyProfilePortForwards(profile)
        }

        return session
    }

    private attachSSHSessionHandlers (session: SSHSession): void {
        this.attachSessionHandler(session.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
        })

        this.attachSessionHandler(session.willDestroy$, () => {
            // Lets the auth loop move on instead of waiting on a panel that is gone
            this.activeKIPrompt?.reject()
            this.activeKIPrompt = null
            // Tabs jumping through this one, dropped with it, reconnect after it rather than race it
            if (this.profile.behaviorOnSessionEnd === 'reconnect' && !this.isDisconnectedByHand && this.frontend && this.profile.id) {
                this.startup.expect([this.profile.id])
            }
        })

        this.attachSessionHandler(session.keyboardInteractivePrompt$, prompt => {
            this.activeKIPrompt = prompt
            setTimeout(() => {
                this.frontend?.scrollToBottom()
            })
        })
    }

    /** Takes over the connection and shell of a tab another window sent here */
    private async adoptTransferredSession (state: SSHTabTransferState): Promise<void> {
        const ssh = new SSHSession(this.injector, this.profile)
        this.attachSSHSessionHandlers(ssh)
        await ssh.adopt(state.session)
        this.sshSession = ssh
        this.sshMultiplexer.addSession(ssh)
        const shell = new SSHShellSession(this.injector, ssh, this.profile)
        this.setSession(shell)
        this.attachSessionHandler(shell.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
        })
        await shell.adopt(state.shellStreamId)
        shell.resize(this.size.columns, this.size.rows)
    }

    /**
     * Moves live with its connection when nothing else uses it: another tab reusing it, or a
     * connection tunnelled through it (a jump host, which may be shared as well)
     */
    async prepareTransfer (): Promise<TabTransfer|null> {
        const ssh = this.sshSession
        const shell = this.session
        if (shell instanceof SSHMoshSession) {
            throw new Error(this.translate.instant(_('Mosh tabs cannot move to another window yet')))
        }
        if (!ssh?.open || !shell?.open || !shell.shell) {
            throw new Error(this.translate.instant(_('The session is not running')))
        }
        if (this.profile.options.jumpHost) {
            throw new Error(this.translate.instant(_('Tabs connected through a jump host cannot move to another window yet')))
        }
        if (!ssh.isUsedOnlyBy(1)) {
            throw new Error(this.translate.instant(_('Another tab uses the same SSH connection')))
        }
        this.sftpPanelVisible = false
        await ssh.hold()
        let transfer: TabTransfer
        try {
            const shellStreamId = shell.shell.id
            transfer = await this.prepareLiveTransfer(token => {
                token.sshTransfer = { session: ssh.getTransferState(), shellStreamId } satisfies SSHTabTransferState
            })
        } catch (error) {
            await ssh.resume().catch(() => null)
            throw error
        }
        return {
            token: transfer.token,
            commit: async () => {
                await transfer.commit()
                ssh.release()
            },
            cancel: async () => {
                await transfer.cancel()
                await ssh.resume()
            },
        }
    }

    protected onSessionDestroyed (): void {
        if (this.frontend) {
            // Session was closed abruptly
            this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` ${this.sshSession?.profile.options.host}: session closed\r\n`)

            super.onSessionDestroyed()
        }
    }

    /** True when this tab runs mosh-client rather than an SSH shell */
    get usesMosh (): boolean {
        return !!this.profile.options.mosh && this.hostApp.platform !== Platform.Web
    }

    private async initializeSessionMaybeMultiplex (multiplex = true): Promise<void> {
        this.sshSession = await this.setupOneSession(this.injector, this.profile, multiplex)
        if (this.usesMosh) {
            const mosh = new SSHMoshSession(this.injector, this.sshSession, this.profile)
            this.attachSessionHandler(mosh.serviceMessage$, msg => {
                this.write(`\r${colors.black.bgWhite(' mosh ')} ${msg}\r\n`)
            })
            this.setSession(mosh)
            await mosh.start(this.size)
            return
        }
        const session = new SSHShellSession(this.injector, this.sshSession, this.profile)

        this.setSession(session)
        this.attachSessionHandler(session.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
            session.resize(this.size.columns, this.size.rows)
        })

        await session.start()

        this.session?.resize(this.size.columns, this.size.rows)
    }

    async initializeSession (): Promise<void> {
        this.reconnectDialogMessage = null
        this.lastConnectError = null
        await super.initializeSession()
        const fail = (e: any) => {
            if (!this.frontend) {
                // The tab has been closed
                return
            }
            console.error('SSH session initialization failed', e)
            this.write(colors.black.bgRed(' X ') + ' ' + colors.red(e.message) + '\r\n')
            // Don't leave a dead tab: offer to try again. Only the user retries, even with
            // `behaviorOnSessionEnd: 'reconnect'`, so a host that stays down cannot cause a loop.
            this.lastConnectError = e?.message ?? String(e)
            this.offerReconnection()
        }
        const transferred = this.sshTransfer
        this.sshTransfer = null
        if (transferred) {
            // A reconnect later starts a fresh connection
            try {
                await this.adoptTransferredSession(transferred)
            } catch (e) {
                fail(e)
            }
            return
        }
        this.reusedSession = false
        try {
            await this.initializeSessionMaybeMultiplex(true)
        } catch (e) {
            // Retrying a fresh connection only helps when a reused one failed: after a rejected
            // login it would just ask for the same credentials again
            if (!this.reusedSession || !this.frontend) {
                fail(e)
                return
            }
            try {
                await this.initializeSessionMaybeMultiplex(false)
            } catch (e2) {
                fail(e2)
                return
            }
        }
    }

    /** Also shows a dialog in the middle of the tab, with the error when connecting failed */
    offerReconnection (): void {
        const alreadyOffered = this.reconnectOffered
        super.offerReconnection()
        if (!alreadyOffered && this.reconnectOffered) {
            this.reconnectDialogMessage = this.lastConnectError ?? this.translate.instant(_('The session was closed'))
        }
    }

    async reconnect (): Promise<void> {
        this.reconnectDialogMessage = null
        await super.reconnect()
    }

    /** Hides the reconnect dialog; pressing a key in the terminal still reconnects */
    dismissReconnectDialog (): void {
        this.reconnectDialogMessage = null
        this.frontend?.focus()
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken> {
        const token = await super.getRecoveryToken(options)
        if (this.profile.options.rememberCwd) {
            const cwd = await this.session?.getWorkingDirectory() ?? this.profile.options.cwd
            if (cwd) {
                token.profile = {
                    ...token.profile,
                    options: {
                        ...token.profile.options,
                        cwd,
                    },
                }
            }
        }
        return token
    }

    showPortForwarding (): void {
        this.modals.open(SSHPortForwardingModal, { session: this.sshSession! }).result.catch(() => null)
    }

    async canClose (context?: TabCloseContext): Promise<TabCloseResult> {
        if (!this.session?.open) {
            return true
        }
        if (!(this.profile.options.warnOnClose ?? this.config.store.ssh.warnOnClose)) {
            return true
        }
        return this.confirmDisconnect(context)
    }

    async openSFTP (): Promise<void> {
        this.sftpPath = await this.session?.getWorkingDirectory() ?? this.sftpPath
        setTimeout(() => {
            this.sftpPanelVisible = true
        }, 100)
    }

    /** Uploads picked files into a remote directory over SCP, for servers without SFTP */
    async uploadWithSCP (): Promise<void> {
        const session = this.sshSession
        if (!session?.open) {
            return
        }
        const directory = await this.promptRemotePath(this.translate.instant('Remote directory to upload into'), await this.session?.getWorkingDirectory() ?? '')
        if (directory === null) {
            return
        }
        const transfers = await this.platform.startUpload({ multiple: true })
        const scp = session.openSCP()
        for (const transfer of transfers) {
            try {
                await scp.upload(posixPath.join(directory || '.', transfer.getName()), transfer)
            } catch (error) {
                this.notifications.error(this.translate.instant('SCP upload failed'), error instanceof Error ? error.message : String(error))
            }
        }
    }

    /** Downloads one remote file over SCP */
    async downloadWithSCP (): Promise<void> {
        const session = this.sshSession
        if (!session?.open) {
            return
        }
        const cwd = await this.session?.getWorkingDirectory()
        const path = await this.promptRemotePath(this.translate.instant('Remote file to download'), cwd ? posixPath.join(cwd, '/') : '')
        if (!path) {
            return
        }
        try {
            await session.openSCP().download(path, header => this.platform.startDownload(header.name, header.mode, header.size))
        } catch (error) {
            this.notifications.error(this.translate.instant('SCP download failed'), error instanceof Error ? error.message : String(error))
        }
    }

    private async promptRemotePath (prompt: string, value: string): Promise<string|null> {
        const modal = this.modals.open<PromptModalProps, PromptResult|null>(PromptModal, { prompt, value })
        const result = await modal.result.catch(() => null)
        return result ? result.value.trim() : null
    }

    /** Clicks on the tab body close the SFTP panel (was a `@HostListener('click')`) */
    onClick (): void {
        this.sftpPanelVisible = false
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.charCodeAt(this.recentInputs.length - 1) === 4 ||
        this.recentInputs.endsWith('exit\r')
    }
}
