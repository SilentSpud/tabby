import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import { _, Injector, ModalService, Backend, ConfigService, FileProvidersService, NotificationsService, PromptModal, PromptModalProps, PromptResult, LogService, Logger, TranslateService, Platform, HostAppService, bytesToBase64, bytesToHex, bytesToString, hostInfo, randomBytes, stringToBytes } from 'tabby-core'
import { Socket } from '../net'
import { Subject, Observable } from 'rxjs'
import { HostKeyPromptModal, HostKeyPromptModalProps } from '../components/hostKeyPromptModal.component'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SocksProxyCredentials } from './socksProxyAuth'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { SFTPSession } from './sftp'
import { SCPSession } from './scp'
import { SCPFallbackSession, ShellFileSystem } from './shellFs'
import { SSHAlgorithmType, SSHProfile, AutoPrivateKeyLocator, PortForwardType, ForwardedPortConfig } from '../api'
import { ForwardedPort } from './forwards'
import { X11Socket } from './x11'
import { supportedAlgorithms } from '../algorithms'
import { preferredAlgorithmList } from '../algorithmPreferences'
import { requestShellPTY, SSHShellChannelOptions } from './shellChannel'
import * as russh from '../russh'
import { selectNextAuthMethod, updateAuthPlanAfterFailure } from './authMethodSelection'
import { bridgeSocketToChannel } from './socketChannel'
import { parseProxyCommand } from './proxyCommand'
import { SecondaryVerificationService, isOtpPrompt, targetForProfile } from 'tabby-terminal'
import { planKeyboardInteractiveAnswers, refreshPrefilledCodes } from './keyboardInteractiveAnswers'
import { sanitizeServerText } from '../serverText'
import { resolveAgentSpec } from './agentSpec'

async function digest (algorithm: 'SHA-256'|'SHA-512', data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest(algorithm, data as BufferSource))
}

/** An authenticated connection on its way to another window ([[SSHSession.adopt]]) */
export interface SSHSessionTransferState {
    clientId: number
    authUsername: string|null
    x11Requested: boolean
    forwardedPorts: ForwardedPortConfig[]
}

export interface Prompt {
    prompt: string
    echo?: boolean
}

type AuthMethod = {
    type: 'none'|'prompt-password'|'hostbased'
} | {
    type: 'keyboard-interactive',
    /** Answers password prompts without showing them, once per login (like the `password` method would) */
    savedPassword?: string
    /** The password was typed for the `password` method moments ago, rather than saved */
    typedPassword?: boolean
} | {
    type: 'saved-password',
    password: string
} | {
    type: 'publickey'
    name: string
    contents: Uint8Array
} | ({
    type: 'agent',
    publicKey?: russh.SshPublicKey
} & ({
    kind: 'unix-socket',
    path: string
} | {
    kind: 'named-pipe',
    path: string
} | {
    kind: 'pageant',
}))

function sshAuthTypeForMethod (m: AuthMethod): string {
    switch (m.type) {
        case 'none': return 'none'
        case 'hostbased': return 'hostbased'
        case 'prompt-password': return 'password'
        case 'saved-password': return 'password'
        case 'keyboard-interactive': return 'keyboard-interactive'
        case 'publickey': return 'publickey'
        case 'agent': return 'publickey'
    }
}

export class KeyboardInteractivePrompt {
    readonly responses: string[] = []

    private _resolve: (value: string[]) => void
    private _reject: (reason: any) => void
    readonly promise = new Promise<string[]>((resolve, reject) => {
        this._resolve = resolve
        this._reject = reject
    })

    constructor (
        public name: string,
        public instruction: string,
        public prompts: Prompt[],
    ) {
        this.responses = new Array(this.prompts.length).fill('')
    }

    isAPasswordPrompt (index: number): boolean {
        return !this.isAnOtpPrompt(index) && this.prompts[index].prompt.toLowerCase().includes('password') && !this.prompts[index].echo
    }

    isAnOtpPrompt (index: number): boolean {
        return isOtpPrompt(this.prompts[index].prompt)
    }

    respond (): void {
        this._resolve(this.responses)
    }

    reject (): void {
        this._reject(new Error('Keyboard-interactive auth rejected'))
    }
}

export class SSHSession {
    shell?: russh.Channel
    ssh: russh.SSHClient|russh.AuthenticatedSSHClient
    sftp?: russh.SFTP
    /** Set once SFTP failed to start and the server can be browsed without it */
    private shellFs?: ShellFileSystem
    forwardedPorts: ForwardedPort[] = []
    jumpChannel: russh.NewChannel|null = null
    savedPassword?: string
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    get keyboardInteractivePrompt$ (): Observable<KeyboardInteractivePrompt> { return this.keyboardInteractivePrompt }
    get willDestroy$ (): Observable<void> { return this.willDestroy }

    activePrivateKey: russh.KeyPair|null = null
    /** A shell channel of this connection requested X11 forwarding (see `handleX11ChannelOpen`) */
    private x11Requested = false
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
    private pendingProfileForwards = new Map<string, Promise<void>>()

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

        this.willDestroy$.subscribe(() => {
            for (const port of this.forwardedPorts) {
                port.stopLocalListener()
            }
        })
    }

    private addPublicKeyAuthMethod (name: string, contents: Uint8Array) {
        this.allAuthMethods.push({
            type: 'publickey',
            name,
            contents,
        })
    }

    /** In tabby-web: the SSH client runs in the page (WebAssembly), with no local machine to reach */
    private get isWeb (): boolean {
        return this.hostApp.platform === Platform.Web
    }

    async init (): Promise<void> {
        this.allAuthMethods = [{ type: 'none' }]
        if (this.isWeb && this.profile.options.auth === 'agent') {
            this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' Agent authentication is not available in the browser')
        }
        if (!this.isWeb && (!this.profile.options.auth || this.profile.options.auth === 'agent')) {
            const spec = await this.getAgentConnectionSpec()
            if (!spec) {
                // getAgentConnectionSpec() already emitted a detailed reason.
            } else {
                const selected = this.profile.options.auth === 'agent' ? this.profile.options.agentPublicKey : null
                if (selected) {
                    try {
                        this.allAuthMethods.push({ type: 'agent', ...spec, publicKey: russh.parsePublicKey(selected) } as AuthMethod)
                    } catch (error) {
                        this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` The selected agent key is invalid: ${error}`)
                    }
                }
                if (!selected || !this.profile.options.agentIdentitiesOnly) {
                    // If user configured specific private keys, try to load their corresponding
                    // .pub files and use them first for agent-identity authentication
                    if (this.profile.options.privateKeys.length) {
                        for (let pk of this.profile.options.privateKeys) {
                            pk = pk.replace('%h', this.profile.options.host)
                            pk = pk.replace('%r', this.profile.options.user)

                            // Try to load as public key file
                            let pubKeyPath = pk
                            if (!pk.endsWith('.pub')) {
                                pubKeyPath = pk + '.pub'
                            }

                            try {
                                const pubKeyContent = await this.fileProviders.retrieveFile(pubKeyPath)
                                const publicKey = russh.parsePublicKey(bytesToString(pubKeyContent))
                                this.allAuthMethods.push({
                                    type: 'agent',
                                    ...spec,
                                    publicKey,
                                } as AuthMethod)
                                this.emitServiceMessage(`Loaded public key for agent auth: ${pubKeyPath}`)
                            } catch (error) {
                                // Not a public key file or doesn't exist, skip
                                this.emitServiceMessage(
                                    `Could not load public key for agent auth from ${pubKeyPath}: ${error}. ` +
                                    `Agent-identity authentication will not be attempted for this key.`,
                                )
                            }
                        }
                    }

                    // Fallback agent auth that tries all keys
                    this.allAuthMethods.push({
                        type: 'agent',
                        ...spec,
                    })
                }
            }
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'publicKey') {
            if (this.profile.options.privateKeys.length) {
                for (let pk of this.profile.options.privateKeys) {
                    let contents: Uint8Array
                    pk = pk.replace('%h', this.profile.options.host)
                    pk = pk.replace('%r', this.profile.options.user)
                    try {
                        contents = await this.fileProviders.retrieveFile(pk)
                    } catch (error) {
                        this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Could not load private key ${pk}: ${error}`)
                        continue
                    }

                    // If the file parses as a public key, it was likely a .pub file
                    // mistakenly configured in the privateKeys list. In that case,
                    // skip it here and warn the user instead of treating it as a
                    // private key.
                    try {
                        russh.parsePublicKey(bytesToString(contents))
                        this.emitServiceMessage(
                            colors.bgYellow.yellow.black(' ! ') +
                            ` Expected a private key, but ${pk} appears to be a public key. Skipping it for private key authentication.`,
                        )
                        continue
                    } catch {
                        // Not a valid public key; treat the file contents as a private key below.
                    }

                    this.addPublicKeyAuthMethod(pk, contents)
                }
            } else {
                for (const importer of this.privateKeyImporters) {
                    for (const [name, contents] of await importer.getKeys()) {
                        this.addPublicKeyAuthMethod(name, contents)
                    }
                }
            }
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            if (typeof this.profile.options.password === 'string') {
                this.allAuthMethods.push({ type: 'saved-password', password: this.profile.options.password })
            }
        }
        // Password profiles get keyboard-interactive too: PAM servers ask for the password (and any
        // one-time code) there, and the plain `password` method can't carry the second factor
        if (!this.profile.options.auth || this.profile.options.auth === 'keyboardInteractive' || this.profile.options.auth === 'password') {
            if (typeof this.profile.options.password === 'string') {
                this.allAuthMethods.push({ type: 'keyboard-interactive', savedPassword: this.profile.options.password })
            }
            this.allAuthMethods.push({ type: 'keyboard-interactive' })
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            this.allAuthMethods.push({ type: 'prompt-password' })
        }
        this.allAuthMethods.push({ type: 'hostbased' })
    }

    private async populateStoredPasswordsForResolvedUsername (): Promise<void> {
        if (!this.authUsername) {
            return
        }

        const storedPassword = await this.passwordStorage.loadPassword(this.profile, this.authUsername)
        if (storedPassword == null) {
            return
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            const hasSavedPassword = this.allAuthMethods.some(method => method.type === 'saved-password' && method.password === storedPassword)
            if (!hasSavedPassword) {
                const promptIndex = this.allAuthMethods.findIndex(method => method.type === 'prompt-password')
                const insertIndex = promptIndex >= 0 ? promptIndex : this.allAuthMethods.length
                this.allAuthMethods.splice(insertIndex, 0, { type: 'saved-password', password: storedPassword })
            }
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'keyboardInteractive' || this.profile.options.auth === 'password') {
            const existingSaved = this.allAuthMethods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === storedPassword)
            if (!existingSaved) {
                const updatable = this.allAuthMethods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === undefined)
                if (updatable && updatable.type === 'keyboard-interactive') {
                    updatable.savedPassword = storedPassword
                } else {
                    this.allAuthMethods.push({ type: 'keyboard-interactive', savedPassword: storedPassword })
                }
            }
        }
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
            this.passwordStorage.deletePassword(this.profile, this.authUsername ?? undefined)
            throw new Error('Authentication rejected')
        }

        // auth success

        if (this.savedPassword != null) {
            this.passwordStorage.savePassword(this.profile, this.savedPassword, this.authUsername ?? undefined)
        }

        if (this.isWeb && this.profile.options.forwardedPorts.length) {
            this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' Port forwarding is not available in the browser; the forwards of this profile are skipped')
        }

        this.open = true

        this.handleServerChannels(authenticatedClient)

        // After `open`: addPortForward drops a bind that finishes once the session is closed
        void this.applyProfilePortForwards(this.profile)
    }

    /** Forwarded connections, X11 and agent channels the server opens on an authenticated connection */
    private handleServerChannels (ssh: russh.AuthenticatedSSHClient): void {
        ssh.tcpChannelOpen$.subscribe(async event => {
            this.logger.info(`Incoming forwarded connection: ${event.clientAddress}:${event.clientPort} -> ${event.targetAddress}:${event.targetPort}`)

            const channel = await ssh.activateChannel(event.channel)

            const forward = this.forwardedPorts.find(x => x.port === event.targetPort && x.host === event.targetAddress)
            if (!forward) {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Rejected incoming forwarded connection for unrecognized port ${event.targetAddress}:${event.targetPort}`)
                channel.close()
                return
            }

            const socket = new Socket()
            socket.connect(forward.targetPort, forward.targetAddress)
            socket.on('error', e => {
                // The bridge below closes the channel once the failed socket closes.
                this.logger.warn(`Could not forward the remote connection to ${forward.targetAddress}:${forward.targetPort}: ${e}`)
            })

            this.setupSocketChannelEvents(channel, socket, 'Remote forward')

            socket.on('connect', () => {
                this.logger.info('Connection forwarded')
            })
        })

        ssh.x11ChannelOpen$.subscribe(event => {
            this.handleX11ChannelOpen(event).catch(error => this.logger.error('X11 channel failed:', error))
        })

        ssh.agentChannelOpen$.subscribe(async newChannel => {
            const channel = await ssh.activateChannel(newChannel)

            if (!this.profile.options.agentForward) {
                this.logger.warn('Rejecting unsolicited agent channel: agent forwarding is disabled')
                await channel.close()
                return
            }

            const spec = await this.getAgentConnectionSpec()
            if (!spec) {
                await channel.close()
                return
            }

            const agent = await russh.SSHAgentStream.connect(spec)
            channel.data$.subscribe(data => agent.write(data))
            agent.data$.subscribe(data => channel.write(data), undefined, () => channel.close())
            channel.closed$.subscribe(() => agent.close())
        })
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

    /** What another window needs to carry on with this connection ([[adopt]]) */
    getTransferState (): SSHSessionTransferState {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Not connected')
        }
        return {
            clientId: this.ssh.clientId,
            authUsername: this.authUsername,
            x11Requested: this.x11Requested,
            forwardedPorts: this.forwardedPorts.map(fw => ({
                type: fw.type,
                host: fw.host,
                port: fw.port,
                targetAddress: fw.targetAddress,
                targetPort: fw.targetPort,
                description: fw.description,
            })),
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
        for (const fw of this.forwardedPorts) {
            if (fw.type !== PortForwardType.Remote) {
                fw.stopLocalListener()
            }
        }
    }

    /** Takes the connection back after a failed move */
    async resume (): Promise<void> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            return
        }
        await this.ssh.resume()
        await this.rebindLocalForwards(this.forwardedPorts.filter(fw => fw.type !== PortForwardType.Remote))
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

    /** Continues a connection another window authenticated and held ([[getTransferState]]) */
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
        this.handleServerChannels(ssh)
        const forwards = state.forwardedPorts.map(config => Object.assign(new ForwardedPort(), config))
        // Remote forwards stay bound on the server; their connections now arrive here
        this.forwardedPorts.push(...forwards.filter(fw => fw.type === PortForwardType.Remote))
        await this.rebindLocalForwards(forwards.filter(fw => fw.type !== PortForwardType.Remote))
    }

    private async rebindLocalForwards (forwards: ForwardedPort[]): Promise<void> {
        this.forwardedPorts = this.forwardedPorts.filter(fw => !forwards.includes(fw))
        await Promise.all(forwards.map(fw => this.addPortForward(fw).catch(e => {
            this.notifications.error(
                this.translate.instant(_('Failed to forward port {fw}'), { fw: fw.toString() }),
                e.toString(),
            )
        })))
    }

    /**
     * A server-opened X11 channel. Accepted only on a connection where a shell channel asked for
     * X11 forwarding (like OpenSSH): otherwise a malicious server could reach the local X
     * display (keystrokes, screen contents) without the user having enabled X11 forwarding.
     */
    async handleX11ChannelOpen (event: russh.X11ChannelOpenEvent): Promise<void> {
        this.logger.info(`Incoming X11 connection from ${event.clientAddress}:${event.clientPort}`)

        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open X11 channel before auth')
        }

        const channel = await this.ssh.activateChannel(event.channel)

        if (!this.x11Requested) {
            this.logger.warn('Rejecting unsolicited X11 channel: X11 forwarding was not requested')
            this.emitServiceMessage(colors.bgRed.black(' X ') + ' Rejected an X11 connection: X11 forwarding is not enabled for this connection')
            await channel.close()
            return
        }

        const displaySpec = (this.config.store.ssh.x11Display || await X11Socket.getEnvironmentDisplay(this.backend)) ?? 'localhost:0'
        this.logger.debug(`Trying display ${displaySpec}`)

        const socket = new X11Socket()
        try {
            const x11Stream = await socket.connect(displaySpec)
            this.logger.info('Connection forwarded')
            this.setupSocketChannelEvents(channel, x11Stream, 'X11 forward')
        } catch (e) {
            this.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not connect to the X server: ${e}`)
            this.emitServiceMessage(`    Tabby tried to connect to ${JSON.stringify(X11Socket.resolveDisplaySpec(displaySpec))} based on the DISPLAY environment var (${displaySpec})`)
            if (hostInfo.platform === 'win32') {
                this.emitServiceMessage('    To use X forwarding, you need a local X server, e.g.:')
                this.emitServiceMessage('    * VcXsrv: https://sourceforge.net/projects/vcxsrv/')
                this.emitServiceMessage('    * Xming: https://sourceforge.net/projects/xming/')
            }
            channel.close()
        }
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

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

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

        let remainingMethods = [...this.allAuthMethods]
        let methodsLeft = noneResult.remainingMethods
        // The password last sent with the `password` method, offered again to keyboard-interactive
        let lastPassword: string|null = null
        let passwordFallbackAdded = false
        // Each rule and the saved password answer automatically once per login, so a wrong one can't loop
        const verification = this.secondaryVerification.createSession()
        let passwordAnsweredAutomatically = false

        const updateAuthPlan = (failure: russh.AuthFailure) => {
            const plan = updateAuthPlanAfterFailure(
                remainingMethods,
                failure,
                sshAuthTypeForMethod,
                (authType, partialSuccess): AuthMethod|null => {
                    if (authType !== 'keyboard-interactive') {
                        return null
                    }
                    if (partialSuccess) {
                        return { type: 'keyboard-interactive' }
                    }
                    // PAM servers reject a password that needs a one-time code too, then take both over k-i
                    if (lastPassword != null && !passwordFallbackAdded) {
                        passwordFallbackAdded = true
                        this.emitServiceMessage(this.translate.instant(_('Password rejected, trying keyboard-interactive')))
                        return { type: 'keyboard-interactive', savedPassword: lastPassword, typedPassword: true }
                    }
                    return null
                },
            )
            remainingMethods = plan.remainingMethods
            if (plan.allowedMethods.length) {
                methodsLeft = plan.allowedMethods
            }
        }

        while (true) {
            let method = selectNextAuthMethod(remainingMethods, methodsLeft, sshAuthTypeForMethod)
            // Like OpenSSH, keyboard-interactive goes before password when the server takes both: with
            // PAM, a failed password attempt can make the server drop the connection after the code
            if (method && sshAuthTypeForMethod(method) === 'password' && methodsLeft.includes('keyboard-interactive')) {
                method = remainingMethods.find(m => m.type === 'keyboard-interactive') ?? method
            }

            // A server that hangs up has rejected the login, even though that destroys the session too
            if (!this.previouslyDisconnected) {
                this.assertNotDestroyed()
            }
            if (this.previouslyDisconnected || !method) {
                return null
            }

            remainingMethods = remainingMethods.filter(x => x !== method)

            if (method.type === 'saved-password') {
                this.emitServiceMessage(this.translate.instant('Using saved password'))
                lastPassword = method.password
                const result = await this.ssh.authenticateWithPassword(this.authUsername, method.password)
                if (result instanceof russh.AuthenticatedSSHClient) {
                    return result
                }
                updateAuthPlan(result)
            }
            if (method.type === 'prompt-password') {
                const prefilledPassword = await this.passwordStorage.loadPassword(this.profile, this.authUsername)
                const modal = this.modals.open<PromptModalProps, PromptResult|null>(PromptModal, {
                    prompt: `Password for ${this.authUsername}@${this.profile.options.host}`,
                    password: true,
                    showRememberCheckbox: true,
                    value: prefilledPassword ?? undefined,
                })

                try {
                    const promptResult = await modal.result.catch(() => null)
                    this.assertNotDestroyed()
                    if (promptResult) {
                        if (promptResult.remember) {
                            this.savedPassword = promptResult.value
                        }
                        lastPassword = promptResult.value
                        const result = await this.ssh.authenticateWithPassword(this.authUsername, promptResult.value)
                        if (result instanceof russh.AuthenticatedSSHClient) {
                            return result
                        }
                        updateAuthPlan(result)
                    } else {
                        continue
                    }
                } catch {
                    continue
                }
            }
            if (method.type === 'publickey') {
                try {
                    const key = await this.loadPrivateKey(method.name, method.contents)
                    this.emitServiceMessage(`Trying private key: ${method.name}`)
                    const result = await this.ssh.authenticateWithKeyPair(this.authUsername, key, null)
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    updateAuthPlan(result)
                } catch (e) {
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to load private key ${method.name}: ${e}`)
                    continue
                }
            }
            if (method.type === 'keyboard-interactive') {
                let state: russh.AuthenticatedSSHClient|russh.KeyboardInteractiveAuthenticationState = await this.ssh.startKeyboardInteractiveAuthentication(this.authUsername)

                while (true) {
                    if (!this.previouslyDisconnected) {
                        this.assertNotDestroyed()
                    }
                    if (state.state === 'failure') {
                        updateAuthPlan(state)
                        break
                    }

                    const prompts = state.prompts()

                    let responses: string[] = []
                    // OpenSSH can send a k-i request without prompts
                    // just respond ok to it
                    if (prompts.length > 0) {
                        const prompt = new KeyboardInteractivePrompt(
                            state.name,
                            state.instructions,
                            state.prompts(),
                        )

                        const target = targetForProfile(this.profile, this.authUsername)
                        const plan = await planKeyboardInteractiveAnswers(
                            prompt.prompts.map((p, i) => ({ prompt: p.prompt, echo: p.echo, isPassword: prompt.isAPasswordPrompt(i) })),
                            {
                                findRule: text => verification.find(text, 'keyboard-interactive', target),
                                answer: rule => this.secondaryVerification.answer(rule, target),
                                savedPassword: method.savedPassword ?? null,
                                passwordAnswered: passwordAnsweredAutomatically,
                            },
                        )
                        plan.responses.forEach((r, i) => { prompt.responses[i] = r })

                        if (plan.automatic) {
                            prompt.prompts.forEach((p, i) => {
                                const source = plan.sources[i]!
                                let how: string
                                if (source.kind === 'rule') {
                                    verification.markFired(source.rule)
                                    how = this.translate.instant(_('(answered by the rule "{rule}")'), { rule: this.secondaryVerification.displayName(source.rule) })
                                } else {
                                    passwordAnsweredAutomatically = true
                                    how = this.translate.instant(method.typedPassword ? _('(the password sent above)') : _('(saved password)'))
                                }
                                this.emitServiceMessage(`${sanitizeServerText(p.prompt.trim())} ${how}`)
                            })
                            responses = [...plan.responses]
                        } else {
                            this.emitKeyboardInteractivePrompt(prompt)

                            // Nobody answers once the session is destroyed. `complete` also fires if it already is.
                            const destroySubscription = this.willDestroy$.subscribe({ complete: () => prompt.reject() })
                            try {
                                responses = await prompt.promise
                            } catch {
                                break // this loop
                            } finally {
                                destroySubscription.unsubscribe()
                            }
                            // The panel may have sat open past a code's period
                            responses = await refreshPrefilledCodes(plan, responses)
                        }
                    }

                    state = await this.ssh.continueKeyboardInteractiveAuthentication(responses)

                    if (state instanceof russh.AuthenticatedSSHClient) {
                        return state
                    }
                }
            }
            if (method.type === 'agent') {
                try {
                    const result = method.publicKey ? await this.ssh.authenticateWithAgentIdentity(this.authUsername, method, method.publicKey) : await this.ssh.authenticateWithAgent(this.authUsername, method)
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    updateAuthPlan(result)
                } catch (e) {
                    const identitySuffix = method.publicKey ? ` with identity ${method.publicKey.fingerprint()}` : ''
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to authenticate using agent${identitySuffix}: ${e}`)
                    continue
                }
            }
        }
        return null
    }

    /** Adds the profile's forwards this connection lacks; a reused connection keeps the union of its tabs' forwards. */
    async applyProfilePortForwards (profile: SSHProfile): Promise<void> {
        if (this.isWeb) {
            return
        }
        // Identity of a tunnel: descriptions don't matter, nor a dynamic forward's unused target
        const keyFor = (port: ForwardedPort) => JSON.stringify([
            port.type, port.host, port.port,
            ...port.type === PortForwardType.Dynamic ? [] : [port.targetAddress, port.targetPort],
        ])
        await Promise.all(profile.options.forwardedPorts.map(async fwConfig => {
            const fw = Object.assign(new ForwardedPort(), fwConfig)
            const key = keyFor(fw)
            if (this.forwardedPorts.some(port => keyFor(port) === key)) {
                return
            }
            const pending = this.pendingProfileForwards.get(key)
            if (pending) {
                return pending
            }
            const adding = this.addPortForward(fw).catch(e => {
                this.notifications.error(
                    this.translate.instant(_('Failed to forward port {fw}'), { fw: fw.toString() }),
                    e.toString(),
                )
            }).finally(() => this.pendingProfileForwards.delete(key))
            this.pendingProfileForwards.set(key, adding)
            return adding
        }))
    }

    async addPortForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Local || fw.type === PortForwardType.Dynamic) {
            await fw.startLocalListener(async (accept, reject, sourceAddress, sourcePort, targetAddress, targetPort) => {
                this.logger.info(`New connection on ${fw}`)
                if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                    this.logger.error(`Connection while unauthenticated on ${fw}`)
                    reject()
                    return
                }
                const channel = await this.ssh.activateChannel(await this.ssh.openTCPForwardChannel({
                    addressToConnectTo: targetAddress,
                    portToConnectTo: targetPort,
                    originatorAddress: sourceAddress ?? '127.0.0.1',
                    originatorPort: sourcePort ?? 0,
                }).catch(err => {
                    this.logger.warn(`Remote has rejected the forwarded connection to ${targetAddress}:${targetPort} via ${fw}: ${err}`)
                    reject()
                    throw err
                }))
                const socket = accept()

                this.setupSocketChannelEvents(channel, socket, 'Local forward')
            }).then(() => {
                if (!this.open) {
                    fw.stopLocalListener()
                    throw new Error('Connection closed before the port forward was ready')
                }
                this.logger.info(`Forwarded ${fw}`)
                this.forwardedPorts.push(fw)
            }).catch(e => {
                this.logger.error(`Failed to forward port ${fw}: ${e}`)
                throw e
            })
        }
        if (fw.type === PortForwardType.Remote) {
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot add remote port forward before auth')
            }
            const ssh = this.ssh
            await this.requestRemoteForward(ssh, fw)
            if (!this.open) {
                // Nothing would serve it; the server may already be gone, so cancelling is best-effort
                ssh.stopForwardingTCPPort(fw.host, fw.port).catch(err => {
                    this.logger.warn(`Could not cancel ${fw} after the connection closed: ${err}`)
                })
                throw new Error('Connection closed before the port forward was ready')
            }
            this.logger.info(`Forwarded ${fw}`)
            this.forwardedPorts.push(fw)
        }
    }

    /** Retries while the server denies the port: a previous session of ours may still hold it. */
    private async requestRemoteForward (ssh: russh.AuthenticatedSSHClient, fw: ForwardedPort, attempts = 3, retryDelay = 700): Promise<void> {
        for (let attempt = 1; ; attempt++) {
            try {
                await ssh.forwardTCPPort(fw.host, fw.port)
                return
            } catch (err) {
                if (attempt >= attempts || err?.kind !== 'requestDenied') {
                    this.logger.error(`Remote rejected port forwarding for ${fw}: ${err}`)
                    throw err
                }
                this.logger.warn(`Remote denied ${fw} (attempt ${attempt}/${attempts}), retrying`)
                await new Promise(resolve => setTimeout(resolve, retryDelay))
            }
        }
    }

    /**
     * sshd keeps a remote forward bound while its side of the session lives, which can outlast
     * our connection (e.g. behind a proxy), so cancel them while the connection still works.
     * Bounded: a half-dead connection must not hold up teardown.
     */
    private async cancelRemoteForwards (timeout = 2000): Promise<void> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            return
        }
        const ssh = this.ssh
        const cancels = this.forwardedPorts.filter(fw => fw.type === PortForwardType.Remote).map(fw =>
            ssh.stopForwardingTCPPort(fw.host, fw.port).catch(err => {
                this.logger.warn(`Failed to cancel remote forward ${fw}: ${err}`)
            }))
        if (!cancels.length) {
            return
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
            Promise.all(cancels),
            new Promise<void>(resolve => {
                timer = setTimeout(() => {
                    this.logger.warn('Timed out cancelling remote forwards')
                    resolve()
                }, timeout)
            }),
        ])
        clearTimeout(timer)
    }

    async removePortForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Local || fw.type === PortForwardType.Dynamic) {
            fw.stopLocalListener()
            this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        }
        if (fw.type === PortForwardType.Remote) {
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot remove remote port forward before auth')
            }
            await this.ssh.stopForwardingTCPPort(fw.host, fw.port)
            this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        }
        this.logger.info(`Stopped forwarding ${fw}`)
    }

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
            await this.cancelRemoteForwards()
            try {
                await this.ssh.disconnect()
            } catch (error) {
                this.logger.error('Could not disconnect SSH session', error)
            }
        }
    }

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

    private setupSocketChannelEvents (channel: russh.Channel, socket: Socket, logPrefix: string): void {
        bridgeSocketToChannel(channel, socket, this.logger, logPrefix, this.willDestroy$)
    }

    async loadPrivateKey (name: string, privateKeyContents: Uint8Array): Promise<russh.KeyPair> {
        this.activePrivateKey = await this.loadPrivateKeyWithPassphraseMaybe(bytesToString(privateKeyContents))
        return this.activePrivateKey
    }

    async loadPrivateKeyWithPassphraseMaybe (privateKey: string): Promise<russh.KeyPair> {
        const keyHash = bytesToHex(await digest('SHA-512', stringToBytes(privateKey)))

        privateKey = privateKey.replaceAll('EC PRIVATE KEY', 'PRIVATE KEY')

        let triedSavedPassphrase = false
        let passphrase: string|null = null
        while (true) {
            try {
                return await russh.KeyPair.parse(privateKey, passphrase ?? undefined)
            } catch (e) {
                if (!triedSavedPassphrase) {
                    passphrase = await this.passwordStorage.loadPrivateKeyPassword(keyHash)
                    triedSavedPassphrase = true
                    continue
                }
                if ([
                    'Error: Keys(KeyIsEncrypted)',
                    'Error: Keys(SshKey(Ppk(Encrypted)))',
                    'Error: Keys(SshKey(Ppk(IncorrectMac)))',
                    'Error: Keys(SshKey(Crypto))',
                ].includes(e.toString())) {
                    await this.passwordStorage.deletePrivateKeyPassword(keyHash)

                    const modal = this.modals.open<PromptModalProps, PromptResult|null>(PromptModal, {
                        prompt: 'Private key passphrase',
                        password: true,
                        showRememberCheckbox: true,
                    })

                    const result = await modal.result.catch(() => {
                        throw new Error('Passphrase prompt cancelled')
                    })

                    passphrase = result?.value ?? null
                    if (passphrase && result?.remember) {
                        this.passwordStorage.savePrivateKeyPassword(keyHash, passphrase)
                    }
                } else {
                    this.notifications.error('Could not read the private key', e.toString())
                    throw e
                }
            }
        }
    }

    ref (): void {
        this.refCount++
    }

    unref (): void {
        this.refCount--
        if (this.refCount === 0) {
            this.destroy()
        }
    }
}
