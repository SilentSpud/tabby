import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import { _, Injector, ModalService, Backend, ConfigService, FileProvidersService, NotificationsService, PromptModal, PromptModalProps, PromptResult, LogService, Logger, TranslateService, Platform, HostAppService, bytesToBase64, bytesToHex, bytesToString, randomBytes } from 'tabby-core'
import { Subject, Observable } from 'rxjs'
import { HostKeyPromptModal, HostKeyPromptModalProps } from '../components/hostKeyPromptModal.component'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SocksProxyCredentials } from './socksProxyAuth'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { SFTPSession } from './sftp'
import { SCPSession } from './scp'
import { SCPFallbackSession, ShellFileSystem } from './shellFs'
import { SSHAlgorithmType, SSHProfile, AutoPrivateKeyLocator, ForwardedPortConfig } from '../api'
import { ForwardedPort } from './forwards'
import { SSHForwarding } from './sshForwarding'
import { supportedAlgorithms } from '../algorithms'
import { preferredAlgorithmList } from '../algorithmPreferences'
import { requestShellPTY, SSHShellChannelOptions } from './shellChannel'
import * as russh from '../russh'
import { parseProxyCommand } from './proxyCommand'
import { SecondaryVerificationService } from 'tabby-terminal'
import { sanitizeServerText } from '../serverText'
import { resolveAgentSpec } from './agentSpec'
import { KeyboardInteractivePrompt, AuthMethod, SSHAuthContext, SSHLogin, addStoredPassword, loadPrivateKeyWithPassphrase, planAuthMethods } from './sshAuth'

async function digest (algorithm: 'SHA-256'|'SHA-512', data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest(algorithm, data as BufferSource))
}

/** An authenticated connection on its way to another window ({@link SSHSession.adopt}) */
export interface SSHSessionTransferState {
    clientId: number
    authUsername: string|null
    x11Requested: boolean
    forwardedPorts: ForwardedPortConfig[]
}

export { KeyboardInteractivePrompt } from './sshAuth'
export type { Prompt } from './sshAuth'

/** One SSH connection: transport, host key check, login, and the shells, SFTP and forwards on it. Reference counted. */
export class SSHSession {
    shell?: russh.Channel
    ssh: russh.SSHClient|russh.AuthenticatedSSHClient
    sftp?: russh.SFTP
    /** Set once SFTP failed to start and the server can be browsed without it */
    private shellFs?: ShellFileSystem
    jumpChannel: russh.NewChannel|null = null
    savedPassword?: string
    /** Notices about the connection for a terminal to show. */
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    /** Server prompts that need the user; a subscriber must respond to or reject each one. */
    get keyboardInteractivePrompt$ (): Observable<KeyboardInteractivePrompt> { return this.keyboardInteractivePrompt }
    /** Emits once at the start of {@link destroy}, then completes. */
    get willDestroy$ (): Observable<void> { return this.willDestroy }

    activePrivateKey: russh.KeyPair|null = null
    authUsername: string|null = null

    open = false

    private logger: Logger
    private refCount = 0
    private allAuthMethods: AuthMethod[] = []
    private serviceMessage = new Subject<string>()
    private keyboardInteractivePrompt = new Subject<KeyboardInteractivePrompt>()
    private willDestroy = new Subject<void>()

    private passwordStorage: PasswordStorageService
    private secondaryVerification: SecondaryVerificationService
    private modals: ModalService
    private hostApp: HostAppService
    private notifications: NotificationsService
    private fileProviders: FileProvidersService
    private config: ConfigService
    private translate: TranslateService
    private backend: Backend
    private knownHosts: SSHKnownHostsService
    private privateKeyImporters: AutoPrivateKeyLocator[]
    private previouslyDisconnected = false
    private destroyed = false
    private _forwarding?: SSHForwarding

    /** The port forwards currently active on this connection. */
    get forwardedPorts (): ForwardedPort[] { return this.forwarding.forwardedPorts }
    set forwardedPorts (value: ForwardedPort[]) { this.forwarding.forwardedPorts = value }

    /** A shell channel of this connection requested X11 forwarding (see `handleX11ChannelOpen`) */
    private get x11Requested (): boolean { return this.forwarding.x11Requested }
    private set x11Requested (value: boolean) { this.forwarding.x11Requested = value }

    /** Whether another session may use this connection: open, authenticated and not disconnected. */
    get isReusable (): boolean {
        return this.open && !this.destroyed && !this.previouslyDisconnected && this.ssh instanceof russh.AuthenticatedSSHClient
    }

    constructor (
        private injector: Injector,
        public profile: SSHProfile,
    ) {
        this.logger = injector.get(LogService).create(`ssh-${profile.options.host}-${profile.options.port}`)

        this.passwordStorage = injector.get(PasswordStorageService)
        this.secondaryVerification = injector.get(SecondaryVerificationService)
        this.modals = injector.get(ModalService)
        this.hostApp = injector.get(HostAppService)
        this.notifications = injector.get(NotificationsService)
        this.fileProviders = injector.get(FileProvidersService)
        this.config = injector.get(ConfigService)
        this.translate = injector.get(TranslateService)
        this.backend = injector.get(Backend)
        this.knownHosts = injector.get(SSHKnownHostsService)
        this.privateKeyImporters = injector.getAll(AutoPrivateKeyLocator)

        this.willDestroy$.subscribe(() => this.forwarding.stopLocalListeners())
    }

    /** In tabby-web: the SSH client runs in the page (WebAssembly), with no local machine to reach */
    private get isWeb (): boolean {
        return this.hostApp.platform === Platform.Web
    }

    private async storePassword (password: string): Promise<void> {
        try {
            await this.passwordStorage.savePassword(this.profile, password, this.authUsername ?? undefined)
        } catch (error) {
            this.notifications.error(this.translate.instant(_('Could not save the password')), String(error?.message ?? error))
        }
    }

    private async forgetRejectedPassword (): Promise<void> {
        try {
            await this.passwordStorage.deletePassword(this.profile, this.authUsername ?? undefined)
        } catch (error) {
            this.logger.warn('Could not remove the rejected password:', error)
        }
    }

    /** Plans which authentication methods to try; {@link start} calls it. */
    async init (): Promise<void> {
        this.allAuthMethods = await planAuthMethods({
            profile: this.profile,
            isWeb: this.isWeb,
            getAgentConnectionSpec: () => this.getAgentConnectionSpec(),
            retrieveFile: path => this.fileProviders.retrieveFile(path),
            privateKeyImporters: this.privateKeyImporters,
            emitServiceMessage: msg => this.emitServiceMessage(msg),
        })
    }

    private async populateStoredPasswordsForResolvedUsername (): Promise<void> {
        if (!this.authUsername) {
            return
        }

        const storedPassword = await this.passwordStorage.loadPassword(this.profile, this.authUsername)
        if (storedPassword == null) {
            return
        }
        addStoredPassword(this.allAuthMethods, this.profile, storedPassword)
    }

    private environment: Promise<Record<string, string>>|null = null

    /** The local process environment (SSH_AUTH_SOCK, DISPLAY, ...), read once per session */
    private getEnvironment (): Promise<Record<string, string>> {
        this.environment ??= this.backend.system.envVars().catch(error => {
            this.logger.warn('Could not read the environment:', error)
            return {}
        })
        return this.environment
    }

    private getAgentConnectionSpec (): Promise<russh.AgentConnectionSpec|null> {
        return resolveAgentSpec({
            platform: this.hostApp.platform,
            config: this.config,
            backend: this.backend,
            getEnvironment: () => this.getEnvironment(),
            report: message => this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' ' + message),
        })
    }

    /** An SFTP session on a shared channel, or one over shell commands and SCP where the server has no SFTP. Needs a logged in connection. */
    async openSFTP (): Promise<SFTPSession> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open SFTP session before auth')
        }
        if (this.shellFs) {
            return new SCPFallbackSession(this.shellFs, command => this.openExecChannel(command), this.injector)
        }
        if (!this.sftp) {
            let sftp: russh.SFTP
            try {
                sftp = await this.ssh.activateSFTP(await this.ssh.openSessionChannel(), this.profile.options.sftpServerCommand)
            } catch (error) {
                const fallback = await this.openShellFileSystem().catch(() => null)
                if (!fallback) {
                    throw error
                }
                this.logger.warn('SFTP is unavailable, browsing with shell commands and SCP:', error)
                this.notifications.notice(this.translate.instant('This server has no SFTP; files are browsed over SCP'))
                this.shellFs = fallback
                return new SCPFallbackSession(fallback, command => this.openExecChannel(command), this.injector)
            }
            this.sftp = sftp
            // Reopen next time once the channel has closed (`complete` alone: the connection went away)
            const forget = () => {
                if (this.sftp === sftp) {
                    this.sftp = undefined
                }
            }
            sftp.closed$.subscribe({ next: forget, complete: forget })
        }
        return new SFTPSession(this.sftp, this.injector)
    }

    /** Null when the server lacks a POSIX shell, `stat` or `scp` */
    private async openShellFileSystem (): Promise<ShellFileSystem|null> {
        const fs = new ShellFileSystem(command => this.openExecChannel(command), this.willDestroy$)
        return await fs.probe() ? fs : null
    }

    /** The connection's round-trip time in milliseconds; needs no channel, so works without SFTP */
    async ping (timeoutMs?: number): Promise<number> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot ping before auth')
        }
        return this.ssh.ping(timeoutMs)
    }

    /** For servers without SFTP: each transfer runs `scp` on its own exec channel */
    openSCP (): SCPSession {
        return new SCPSession(command => this.openExecChannel(command), this.injector.get(LogService).create('scp'))
    }

    /** Stops start() once the session is destroyed, disconnecting a client destroy() did not see */
    private assertNotDestroyed (): void {
        if (!this.destroyed) {
            return
        }
        // `ssh` is only assigned once start() has connected
        this.ssh?.disconnect().catch(() => null)
        throw new Error('SSH session was destroyed while connecting')
    }

    /** Connects through the profile's proxy or jump channel, verifies the host key and logs in. */
    async start (): Promise<void> {
        this.assertNotDestroyed()
        await this.init()
        this.assertNotDestroyed()

        // Offered in the order of the profile's lists, which is the negotiation preference
        const algorithms = {} as Record<SSHAlgorithmType, string[]>
        for (const key of Object.values(SSHAlgorithmType)) {
            algorithms[key] = preferredAlgorithmList(key, this.profile.options.algorithms[key] ?? [])
                .filter(x => supportedAlgorithms[key].includes(x))
        }

        let transport: russh.SshTransport
        let socksCredentials: SocksProxyCredentials|null = null
        const socksTransport = async (auth: russh.SocksProxyAuth|null) => russh.SshTransport.newSocksProxy(
            this.profile.options.socksProxyHost!,
            this.profile.options.socksProxyPort ?? 1080,
            this.profile.options.host,
            this.profile.options.port ?? 22,
            auth ?? undefined,
        )
        if (this.profile.options.proxyCommand) {
            this.emitServiceMessage(colors.bgBlue.black(' Proxy command ') + ` Using ${this.profile.options.proxyCommand}`)

            const argv = parseProxyCommand(
                this.profile.options.proxyCommand,
                this.profile.options.host,
                this.profile.options.port,
                this.profile.options.user,
            )
            transport = await russh.SshTransport.newCommand(argv[0], argv.slice(1))
        } else if (this.jumpChannel) {
            transport = await russh.SshTransport.newSshChannel(this.jumpChannel.take())
            this.jumpChannel = null
        } else if (this.profile.options.socksProxyHost) {
            this.emitServiceMessage(colors.bgBlue.black(' Proxy ') + ` Using ${this.profile.options.socksProxyHost}:${this.profile.options.socksProxyPort}`)
            socksCredentials = new SocksProxyCredentials(this.profile, this.passwordStorage, this.modals)
            transport = await socksTransport(await socksCredentials.get())
        } else if (this.profile.options.httpProxyHost) {
            this.emitServiceMessage(colors.bgBlue.black(' Proxy ') + ` Using ${this.profile.options.httpProxyHost}:${this.profile.options.httpProxyPort}`)
            transport = await russh.SshTransport.newHttpProxy(
                this.profile.options.httpProxyHost,
                this.profile.options.httpProxyPort ?? 8080,
                this.profile.options.host,
                this.profile.options.port ?? 22,
            )
        } else {
            transport = await russh.SshTransport.newSocket(`${this.profile.options.host.trim()}:${this.profile.options.port ?? 22}`)
        }
        this.assertNotDestroyed()

        const connect = (transport: russh.SshTransport) => russh.SSHClient.connect(
            transport,
            async key => {
                this.assertNotDestroyed()
                if (!await this.verifyHostKey(key)) {
                    return false
                }
                this.logger.info('Host key verified')
                return true
            },
            {
                preferred: {
                    ciphers: algorithms[SSHAlgorithmType.CIPHER],
                    kex: algorithms[SSHAlgorithmType.KEX],
                    mac: algorithms[SSHAlgorithmType.HMAC],
                    key: algorithms[SSHAlgorithmType.HOSTKEY],
                    compression: algorithms[SSHAlgorithmType.COMPRESSION],
                },
                keepaliveIntervalSeconds: this.profile.options.keepaliveInterval ? Math.round(this.profile.options.keepaliveInterval / 1000) : undefined,
                keepaliveCountMax: this.profile.options.keepaliveCountMax,
                connectionTimeoutSeconds: this.profile.options.readyTimeout ? Math.round(this.profile.options.readyTimeout / 1000) : undefined,
            },
        )
        for (let attempt = 1; ; attempt++) {
            try {
                this.ssh = await connect(transport)
                break
            } catch (error: any) {
                if (!socksCredentials?.username || error?.kind !== 'proxyAuth' || attempt >= 3) {
                    throw error
                }
                this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` ${error.message}`)
                await socksCredentials.rejected()
                this.assertNotDestroyed()
                transport = await socksTransport(await socksCredentials.get({ prompt: true }))
                this.assertNotDestroyed()
            }
        }
        this.assertNotDestroyed()
        await socksCredentials?.accepted()

        this.ssh.banner$.subscribe(banner => {
            if (!this.profile.options.skipBanner) {
                // The server's text: escape sequences in it must not reach the terminal
                this.emitServiceMessage(sanitizeServerText(banner))
            }
        })

        this.watchDisconnect(this.ssh)

        // Authentication

        this.authUsername ??= this.profile.options.user
        if (!this.authUsername) {
            const modal = this.modals.open<PromptModalProps, PromptResult|null>(PromptModal, { prompt: `Username for ${this.profile.options.host}` })
            try {
                const result = await modal.result.catch(() => null)
                this.authUsername = result?.value ?? null
            } catch {
                this.authUsername = 'root'
            }
            this.assertNotDestroyed()
        }

        if (this.authUsername?.startsWith('$')) {
            try {
                const result = (await this.getEnvironment())[this.authUsername.slice(1)]
                this.authUsername = result ?? this.authUsername
            } catch {
                this.authUsername = 'root'
            }
            this.assertNotDestroyed()
        }

        await this.populateStoredPasswordsForResolvedUsername()
        this.assertNotDestroyed()

        const authenticatedClient = await this.handleAuth()
        if (authenticatedClient) {
            this.ssh = authenticatedClient
            this.assertNotDestroyed()
        } else {
            this.ssh.disconnect().catch(() => null)
            void this.forgetRejectedPassword()
            throw new Error('Authentication rejected')
        }

        // auth success

        if (this.savedPassword != null) {
            // Not awaited: the vault may ask for its passphrase, and the session is ready
            void this.storePassword(this.savedPassword)
        }

        if (this.isWeb && this.profile.options.forwardedPorts.length) {
            this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' Port forwarding is not available in the browser; the forwards of this profile are skipped')
        }

        this.open = true

        this.forwarding.handleServerChannels(authenticatedClient)

        // After `open`: addPortForward drops a bind that finishes once the session is closed
        void this.applyProfilePortForwards(this.profile)
    }

    /** Keeps the connection's end from the server or transport */
    private watchDisconnect (ssh: russh.SSHClient|russh.AuthenticatedSSHClient): void {
        this.previouslyDisconnected = false
        ssh.disconnect$.subscribe(() => {
            // Our own destroy() is not the server hanging up: auth must not read it as a rejection
            if (!this.previouslyDisconnected && !this.destroyed) {
                this.previouslyDisconnected = true
                // Let service messages drain
                setTimeout(() => {
                    this.destroy()
                })
            }
        })
    }

    /** What another window needs to carry on with this connection ({@link adopt}) */
    getTransferState (): SSHSessionTransferState {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Not connected')
        }
        return {
            clientId: this.ssh.clientId,
            authUsername: this.authUsername,
            x11Requested: this.x11Requested,
            forwardedPorts: this.forwarding.getTransferState(),
        }
    }

    /** Whether exactly `count` shells and jumped-to connections hold this connection */
    isUsedOnlyBy (count: number): boolean {
        return this.refCount === count
    }

    /**
     * Holds the connection's events for the window it moves to. Local listeners close now, so
     * that window can bind their ports
     */
    async hold (): Promise<void> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Not connected')
        }
        await this.ssh.hold()
        this.forwarding.holdLocalForwards()
    }

    /** Takes the connection back after a failed move */
    async resume (): Promise<void> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            return
        }
        await this.ssh.resume()
        await this.forwarding.resumeLocalForwards()
    }

    /** The connection lives on in another window: forget it here without disconnecting */
    release (): void {
        if (this.destroyed) {
            return
        }
        this.destroyed = true
        this.open = false
        this.sftp?.close().catch(() => null)
        if (this.ssh instanceof russh.AuthenticatedSSHClient) {
            this.ssh.release()
        }
        this.willDestroy.next()
        this.willDestroy.complete()
        this.serviceMessage.complete()
    }

    /** Continues a connection another window authenticated and held ({@link getTransferState}) */
    async adopt (state: SSHSessionTransferState): Promise<void> {
        const ssh = await russh.AuthenticatedSSHClient.adopt(state.clientId)
        if (!ssh) {
            throw new Error('The connection closed while the tab was moving')
        }
        this.ssh = ssh
        this.authUsername = state.authUsername
        this.x11Requested = state.x11Requested
        this.watchDisconnect(ssh)
        this.open = true
        this.forwarding.handleServerChannels(ssh)
        await this.forwarding.adoptForwards(state.forwardedPorts)
    }

    /** Created on first use: some tests build sessions without the constructor */
    private get forwarding (): SSHForwarding {
        if (!this._forwarding) {
            // eslint-disable-next-line @typescript-eslint/no-this-alias
            const session = this
            this._forwarding = new SSHForwarding({
                get ssh () { return session.ssh },
                get open () { return session.open },
                get agentForward () { return session.profile.options.agentForward },
                get willDestroy$ () { return session.willDestroy$ },
                get isWeb () { return session.isWeb },
                get logger () { return session.logger },
                get config () { return session.config },
                get backend () { return session.backend },
                get notifications () { return session.notifications },
                get translate () { return session.translate },
                emitServiceMessage: msg => session.emitServiceMessage(msg),
                getAgentConnectionSpec: () => session.getAgentConnectionSpec(),
            })
        }
        return this._forwarding
    }

    /**
     * A server-opened X11 channel. Accepted only on a connection where a shell channel asked for
     * X11 forwarding (like OpenSSH)
     */
    handleX11ChannelOpen (event: russh.X11ChannelOpenEvent): Promise<void> {
        return this.forwarding.handleX11ChannelOpen(event)
    }

    /** Adds the profile's forwards this connection lacks; a reused connection keeps the union of its tabs' forwards. */
    applyProfilePortForwards (profile: SSHProfile): Promise<void> {
        return this.forwarding.applyProfilePortForwards(profile)
    }

    /** Starts forwarding according to `fw.type`. */
    addPortForward (fw: ForwardedPort): Promise<void> {
        return this.forwarding.addPortForward(fw)
    }

    /** Stops a forward added with {@link addPortForward}. */
    removePortForward (fw: ForwardedPort): Promise<void> {
        return this.forwarding.removePortForward(fw)
    }

    private async verifyHostKey (key: russh.SshPublicKey): Promise<boolean> {
        this.emitServiceMessage('Host key fingerprint:')
        this.emitServiceMessage(colors.white.bgBlack(` ${key.algorithm()} `) + colors.bgBlackBright(' ' + key.fingerprint() + ' '))
        if (!this.config.store.ssh.verifyHostKeys) {
            return true
        }
        const selector = {
            host: this.profile.options.host,
            port: this.profile.options.port ?? 22,
            type: key.algorithm(),
        }

        const keyDigest = bytesToBase64(await digest('SHA-256', key.bytes()))

        const knownHost = this.profile.options.host ? this.knownHosts.getFor(selector) : null
        if (!knownHost || knownHost.digest !== keyDigest) {
            const modal = this.modals.open<HostKeyPromptModalProps, boolean>(HostKeyPromptModal, { selector, digest: keyDigest })
            return modal.result.catch(() => false)
        }
        return true
    }

    /** Publishes a notice on {@link serviceMessage$} and logs it. */
    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    /** Shows the server's sanitized name and instruction as notices, then publishes the prompt. */
    emitKeyboardInteractivePrompt (prompt: KeyboardInteractivePrompt): void {
        this.logger.info('Keyboard-interactive auth:', prompt.name, prompt.instruction)
        // The name and instruction are the server's text: escape sequences in them must not reach the terminal
        this.emitServiceMessage(colors.bgBlackBright(' ') + ` Keyboard-interactive auth requested: ${sanitizeServerText(prompt.name)}`)
        if (prompt.instruction) {
            for (const line of sanitizeServerText(prompt.instruction).split('\n')) {
                this.emitServiceMessage(line)
            }
        }
        this.keyboardInteractivePrompt.next(prompt)
    }

    /** Runs the login; resolves to the authenticated client, or null when it did not succeed. */
    async handleAuth (): Promise<russh.AuthenticatedSSHClient|null> {
        const subscription = this.ssh.disconnect$.subscribe(() => {
            // Auto auth and >=3 keys found
            if (!this.profile.options.auth && this.allAuthMethods.filter(x => x.type === 'publickey').length >= 3) {
                this.emitServiceMessage('The server has disconnected during authentication.')
                this.emitServiceMessage('This may happen if too many private key authentication attempts are made.')
                this.emitServiceMessage('You can set the specific private key for authentication in the profile settings.')
            }
        })
        try {
            return await this._handleAuth()
        } finally {
            subscription.unsubscribe()
        }
    }

    private async _handleAuth (): Promise<russh.AuthenticatedSSHClient|null> {
        this.activePrivateKey = null

        if (!(this.ssh instanceof russh.SSHClient)) {
            throw new Error('Wrong state for auth handling')
        }

        if (!this.authUsername) {
            throw new Error('No username')
        }

        const noneResult = await this.ssh.authenticateNone(this.authUsername)
        if (noneResult instanceof russh.AuthenticatedSSHClient) {
            return noneResult
        }
        return new SSHLogin(this.ssh, this.authContext(this.authUsername), noneResult).run()
    }

    private authContext (username: string): SSHAuthContext {
        return {
            profile: this.profile,
            username,
            methods: this.allAuthMethods,
            passwordStorage: this.passwordStorage,
            modals: this.modals,
            translate: this.translate,
            secondaryVerification: this.secondaryVerification,
            willDestroy$: this.willDestroy$,
            isDisconnected: () => this.previouslyDisconnected,
            assertNotDestroyed: () => this.assertNotDestroyed(),
            emitServiceMessage: msg => this.emitServiceMessage(msg),
            emitKeyboardInteractivePrompt: prompt => this.emitKeyboardInteractivePrompt(prompt),
            loadPrivateKey: (name, contents) => this.loadPrivateKey(name, contents),
            rememberPassword: password => { this.savedPassword = password },
        }
    }

    /** Disconnects and tells the sessions on top through {@link willDestroy$}. Repeat calls do nothing. */
    async destroy (): Promise<void> {
        if (this.destroyed) {
            return
        }
        // Shells and jump sessions can re-enter teardown from willDestroy.
        this.destroyed = true
        this.open = false
        this.logger.info('Destroying')
        this.willDestroy.next()
        this.willDestroy.complete()
        this.serviceMessage.complete()
        // `ssh` is only assigned once start() has connected
        if (!this.previouslyDisconnected && this.ssh) {
            await this.forwarding.cancelRemoteForwards()
            try {
                await this.ssh.disconnect()
            } catch (error) {
                this.logger.error('Could not disconnect SSH session', error)
            }
        }
    }

    /** Opens a channel with a PTY, sets up X11 and agent forwarding as asked, and starts the shell or `remoteCommand`. */
    async openShellChannel (options: SSHShellChannelOptions): Promise<russh.Channel> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open shell channel before auth')
        }
        const ch = await this.ssh.activateChannel(await this.ssh.openSessionChannel())
        await requestShellPTY(ch, options)
        if (this.isWeb && (options.x11 || this.profile.options.agentForward)) {
            this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' X11 and agent forwarding are not available in the browser')
        }
        if (options.x11 && !this.isWeb) {
            await ch.requestX11Forwarding({
                singleConnection: false,
                authProtocol: 'MIT-MAGIC-COOKIE-1',
                authCookie: bytesToHex(randomBytes(16)),
                screenNumber: 0,
            })
            this.x11Requested = true
        }
        if (this.profile.options.agentForward && !this.isWeb) {
            await ch.requestAgentForwarding()
        }
        if (options.remoteCommand) {
            this.logger.info('Running the profile\'s remote command instead of a shell')
            await ch.requestExec(options.remoteCommand)
        } else {
            await ch.requestShell()
        }
        return ch
    }

    /**
     * Open a session channel and run a single command, without a PTY.
     * Useful for clients that need to run a command without starting a shell.
     */
    async openExecChannel (command: string): Promise<russh.Channel> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open an exec channel before auth')
        }
        const ch = await this.ssh.activateChannel(await this.ssh.openSessionChannel())
        await ch.requestExec(command)
        return ch
    }

    /** Decodes a key, asking for a passphrase if needed, and records it as {@link activePrivateKey}. */
    async loadPrivateKey (name: string, privateKeyContents: Uint8Array): Promise<russh.KeyPair> {
        this.activePrivateKey = await this.loadPrivateKeyWithPassphraseMaybe(bytesToString(privateKeyContents))
        return this.activePrivateKey
    }

    /** Decodes a private key, using a stored passphrase or prompting for one. */
    async loadPrivateKeyWithPassphraseMaybe (privateKey: string): Promise<russh.KeyPair> {
        return loadPrivateKeyWithPassphrase(privateKey, {
            passwordStorage: this.passwordStorage,
            modals: this.modals,
            notifications: this.notifications,
            translate: this.translate,
        })
    }

    /** Registers a user of the connection. */
    ref (): void {
        this.refCount++
    }

    /** Drops a user; the last one destroys the connection. */
    unref (): void {
        this.refCount--
        if (this.refCount === 0) {
            this.destroy()
        }
    }
}
