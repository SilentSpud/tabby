import colors from 'ansi-colors'
import { Observable } from 'rxjs'
import { _, ModalService, NotificationsService, PromptModal, PromptModalProps, PromptResult, TranslateService, bytesToHex, bytesToString, stringToBytes } from 'tabby-core'
import { SecondaryVerificationService, VerificationSession, isOtpPrompt, targetForProfile } from 'tabby-terminal'
import { SSHProfile, AutoPrivateKeyLocator } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import * as russh from '../russh'
import { selectNextAuthMethod, updateAuthPlanAfterFailure } from './authMethodSelection'
import { planKeyboardInteractiveAnswers, refreshPrefilledCodes } from './keyboardInteractiveAnswers'
import { sanitizeServerText } from '../serverText'

export interface Prompt {
    prompt: string
    echo?: boolean
}

export type AuthMethod = {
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

export function sshAuthTypeForMethod (m: AuthMethod): string {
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

/** One round of keyboard-interactive questions from the server. Fill `responses`, then call {@link respond}. */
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

    /** Whether prompt `index` asks for a password: hidden input, the word "password", and not a one-time code. */
    isAPasswordPrompt (index: number): boolean {
        return !this.isAnOtpPrompt(index) && this.prompts[index].prompt.toLowerCase().includes('password') && !this.prompts[index].echo
    }

    /** Whether prompt `index` looks like it asks for a one-time code. */
    isAnOtpPrompt (index: number): boolean {
        return isOtpPrompt(this.prompts[index].prompt)
    }

    /** Sends `responses` to the server. */
    respond (): void {
        this._resolve(this.responses)
    }

    /** Abandons the prompt, rejecting `promise`. */
    reject (): void {
        this._reject(new Error('Keyboard-interactive auth rejected'))
    }
}

export interface AuthPlanningContext {
    profile: SSHProfile
    isWeb: boolean
    getAgentConnectionSpec (): Promise<russh.AgentConnectionSpec|null>
    retrieveFile (path: string): Promise<Uint8Array>
    privateKeyImporters: AutoPrivateKeyLocator[]
    emitServiceMessage (msg: string): void
}

/** The methods a login tries, in order, before the username is known */
export async function planAuthMethods (ctx: AuthPlanningContext): Promise<AuthMethod[]> {
    const { profile } = ctx
    const methods: AuthMethod[] = [{ type: 'none' }]
    if (ctx.isWeb && profile.options.auth === 'agent') {
        ctx.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' Agent authentication is not available in the browser')
    }
    if (!ctx.isWeb && (!profile.options.auth || profile.options.auth === 'agent')) {
        const spec = await ctx.getAgentConnectionSpec()
        if (!spec) {
            // getAgentConnectionSpec() already emitted a detailed reason.
        } else {
            const selected = profile.options.auth === 'agent' ? profile.options.agentPublicKey : null
            if (selected) {
                try {
                    methods.push({ type: 'agent', ...spec, publicKey: russh.parsePublicKey(selected) } as AuthMethod)
                } catch (error) {
                    ctx.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` The selected agent key is invalid: ${error}`)
                }
            }
            if (!selected || !profile.options.agentIdentitiesOnly) {
                // If user configured specific private keys, try to load their corresponding
                // .pub files and use them first for agent-identity authentication
                if (profile.options.privateKeys.length) {
                    for (let pk of profile.options.privateKeys) {
                        pk = pk.replace('%h', profile.options.host)
                        pk = pk.replace('%r', profile.options.user)

                        // Try to load as public key file
                        let pubKeyPath = pk
                        if (!pk.endsWith('.pub')) {
                            pubKeyPath = pk + '.pub'
                        }

                        try {
                            const pubKeyContent = await ctx.retrieveFile(pubKeyPath)
                            const publicKey = russh.parsePublicKey(bytesToString(pubKeyContent))
                            methods.push({
                                type: 'agent',
                                ...spec,
                                publicKey,
                            } as AuthMethod)
                            ctx.emitServiceMessage(`Loaded public key for agent auth: ${pubKeyPath}`)
                        } catch (error) {
                            // Not a public key file or doesn't exist, skip
                            ctx.emitServiceMessage(
                                `Could not load public key for agent auth from ${pubKeyPath}: ${error}. ` +
                                `Agent-identity authentication will not be attempted for this key.`,
                            )
                        }
                    }
                }

                // Fallback agent auth that tries all keys
                methods.push({
                    type: 'agent',
                    ...spec,
                })
            }
        }
    }

    if (!profile.options.auth || profile.options.auth === 'publicKey') {
        if (profile.options.privateKeys.length) {
            for (let pk of profile.options.privateKeys) {
                let contents: Uint8Array
                pk = pk.replace('%h', profile.options.host)
                pk = pk.replace('%r', profile.options.user)
                try {
                    contents = await ctx.retrieveFile(pk)
                } catch (error) {
                    ctx.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Could not load private key ${pk}: ${error}`)
                    continue
                }

                // If the file parses as a public key, it was likely a .pub file
                // mistakenly configured in the privateKeys list. In that case,
                // skip it here and warn the user instead of treating it as a
                // private key.
                try {
                    russh.parsePublicKey(bytesToString(contents))
                    ctx.emitServiceMessage(
                        colors.bgYellow.yellow.black(' ! ') +
                        ` Expected a private key, but ${pk} appears to be a public key. Skipping it for private key authentication.`,
                    )
                    continue
                } catch {
                    // Not a valid public key; treat the file contents as a private key below.
                }

                methods.push({ type: 'publickey', name: pk, contents })
            }
        } else {
            for (const importer of ctx.privateKeyImporters) {
                for (const [name, contents] of await importer.getKeys()) {
                    methods.push({ type: 'publickey', name, contents })
                }
            }
        }
    }
    if (!profile.options.auth || profile.options.auth === 'password') {
        if (typeof profile.options.password === 'string') {
            methods.push({ type: 'saved-password', password: profile.options.password })
        }
    }
    // Password profiles get keyboard-interactive too: PAM servers ask for the password (and any
    // one-time code) there, and the plain `password` method can't carry the second factor
    if (!profile.options.auth || profile.options.auth === 'keyboardInteractive' || profile.options.auth === 'password') {
        if (typeof profile.options.password === 'string') {
            methods.push({ type: 'keyboard-interactive', savedPassword: profile.options.password })
        }
        methods.push({ type: 'keyboard-interactive' })
    }
    if (!profile.options.auth || profile.options.auth === 'password') {
        methods.push({ type: 'prompt-password' })
    }
    methods.push({ type: 'hostbased' })
    return methods
}

/** Adds the password stored for the resolved username, ahead of prompting for one */
export function addStoredPassword (methods: AuthMethod[], profile: SSHProfile, storedPassword: string): void {
    if (!profile.options.auth || profile.options.auth === 'password') {
        const hasSavedPassword = methods.some(method => method.type === 'saved-password' && method.password === storedPassword)
        if (!hasSavedPassword) {
            const promptIndex = methods.findIndex(method => method.type === 'prompt-password')
            const insertIndex = promptIndex >= 0 ? promptIndex : methods.length
            methods.splice(insertIndex, 0, { type: 'saved-password', password: storedPassword })
        }
    }

    if (!profile.options.auth || profile.options.auth === 'keyboardInteractive' || profile.options.auth === 'password') {
        const existingSaved = methods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === storedPassword)
        if (!existingSaved) {
            const updatable = methods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === undefined)
            if (updatable && updatable.type === 'keyboard-interactive') {
                updatable.savedPassword = storedPassword
            } else {
                methods.push({ type: 'keyboard-interactive', savedPassword: storedPassword })
            }
        }
    }
}

export interface PrivateKeyLoadingContext {
    passwordStorage: PasswordStorageService
    modals: ModalService
    notifications: NotificationsService
    translate: TranslateService
}

/** Parses a private key, trying the saved passphrase and then asking for one */
export async function loadPrivateKeyWithPassphrase (privateKey: string, ctx: PrivateKeyLoadingContext): Promise<russh.KeyPair> {
    const keyHash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-512', stringToBytes(privateKey) as BufferSource)))

    privateKey = privateKey.replaceAll('EC PRIVATE KEY', 'PRIVATE KEY')

    let triedSavedPassphrase = false
    let passphrase: string|null = null
    while (true) {
        try {
            return await russh.KeyPair.parse(privateKey, passphrase ?? undefined)
        } catch (e) {
            if (!triedSavedPassphrase) {
                passphrase = await ctx.passwordStorage.loadPrivateKeyPassword(keyHash)
                triedSavedPassphrase = true
                continue
            }
            if ([
                'Error: Keys(KeyIsEncrypted)',
                'Error: Keys(SshKey(Ppk(Encrypted)))',
                'Error: Keys(SshKey(Ppk(IncorrectMac)))',
                'Error: Keys(SshKey(Crypto))',
            ].includes(e.toString())) {
                try {
                    await ctx.passwordStorage.deletePrivateKeyPassword(keyHash)
                } catch (error) {
                    console.warn('Could not remove the saved passphrase:', error)
                }

                const modal = ctx.modals.open<PromptModalProps, PromptResult|null>(PromptModal, {
                    prompt: 'Private key passphrase',
                    password: true,
                    showRememberCheckbox: true,
                })

                const result = await modal.result.catch(() => {
                    throw new Error('Passphrase prompt cancelled')
                })

                passphrase = result?.value ?? null
                if (passphrase && result?.remember) {
                    // Awaited: a wrong passphrase is deleted again on the next round
                    try {
                        await ctx.passwordStorage.savePrivateKeyPassword(keyHash, passphrase)
                    } catch (error) {
                        ctx.notifications.error(ctx.translate.instant(_('Could not save the passphrase')), String(error?.message ?? error))
                    }
                }
            } else {
                ctx.notifications.error('Could not read the private key', e.toString())
                throw e
            }
        }
    }
}

/** What a login needs from its {@link SSHSession} */
export interface SSHAuthContext {
    profile: SSHProfile
    username: string
    /** Every method planned for this connection ({@link planAuthMethods}) */
    methods: readonly AuthMethod[]
    passwordStorage: PasswordStorageService
    modals: ModalService
    translate: TranslateService
    secondaryVerification: SecondaryVerificationService
    willDestroy$: Observable<void>
    /** The server hung up, which rejects the login */
    isDisconnected (): boolean
    assertNotDestroyed (): void
    emitServiceMessage (msg: string): void
    emitKeyboardInteractivePrompt (prompt: KeyboardInteractivePrompt): void
    loadPrivateKey (name: string, contents: Uint8Array): Promise<russh.KeyPair>
    /** A typed password to save once the login succeeds */
    rememberPassword (password: string): void
}

/** One login after `none` was refused: tries the planned methods the server still allows */
export class SSHLogin {
    private remainingMethods: AuthMethod[]
    private methodsLeft: string[]
    /** The password last sent with the `password` method, offered again to keyboard-interactive */
    private lastPassword: string|null = null
    private passwordFallbackAdded = false
    /** Each rule and the saved password answer automatically once per login, so a wrong one can't loop */
    private verification: VerificationSession
    private passwordAnsweredAutomatically = false

    constructor (
        private client: russh.SSHClient,
        private ctx: SSHAuthContext,
        noneFailure: russh.AuthFailure,
    ) {
        this.remainingMethods = [...ctx.methods]
        this.methodsLeft = noneFailure.remainingMethods
        this.verification = ctx.secondaryVerification.createSession()
    }

    async run (): Promise<russh.AuthenticatedSSHClient|null> {
        while (true) {
            const method = this.nextMethod()

            // A server that hangs up has rejected the login, even though that destroys the session too
            if (!this.ctx.isDisconnected()) {
                this.ctx.assertNotDestroyed()
            }
            if (this.ctx.isDisconnected() || !method) {
                return null
            }

            this.remainingMethods = this.remainingMethods.filter(x => x !== method)

            const result = await this.attempt(method)
            if (result) {
                return result
            }
        }
    }

    private nextMethod (): AuthMethod|undefined {
        const method = selectNextAuthMethod(this.remainingMethods, this.methodsLeft, sshAuthTypeForMethod)
        // Like OpenSSH, keyboard-interactive goes before password when the server takes both: with
        // PAM, a failed password attempt can make the server drop the connection after the code
        if (method && sshAuthTypeForMethod(method) === 'password' && this.methodsLeft.includes('keyboard-interactive')) {
            return this.remainingMethods.find(m => m.type === 'keyboard-interactive') ?? method
        }
        return method
    }

    /** The authenticated client, or null to go on with the next method */
    private async attempt (method: AuthMethod): Promise<russh.AuthenticatedSSHClient|null> {
        switch (method.type) {
            case 'saved-password': return this.trySavedPassword(method.password)
            case 'prompt-password': return this.tryPromptedPassword()
            case 'publickey': return this.tryPublicKey(method.name, method.contents)
            case 'keyboard-interactive': return this.tryKeyboardInteractive(method)
            case 'agent': return this.tryAgent(method)
            default: return null
        }
    }

    private updatePlan (failure: russh.AuthFailure): void {
        const plan = updateAuthPlanAfterFailure(
            this.remainingMethods,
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
                if (this.lastPassword != null && !this.passwordFallbackAdded) {
                    this.passwordFallbackAdded = true
                    this.ctx.emitServiceMessage(this.ctx.translate.instant(_('Password rejected, trying keyboard-interactive')))
                    return { type: 'keyboard-interactive', savedPassword: this.lastPassword, typedPassword: true }
                }
                return null
            },
        )
        this.remainingMethods = plan.remainingMethods
        if (plan.allowedMethods.length) {
            this.methodsLeft = plan.allowedMethods
        }
    }

    private async trySavedPassword (password: string): Promise<russh.AuthenticatedSSHClient|null> {
        this.ctx.emitServiceMessage(this.ctx.translate.instant('Using saved password'))
        this.lastPassword = password
        const result = await this.client.authenticateWithPassword(this.ctx.username, password)
        if (result instanceof russh.AuthenticatedSSHClient) {
            return result
        }
        this.updatePlan(result)
        return null
    }

    private async tryPromptedPassword (): Promise<russh.AuthenticatedSSHClient|null> {
        const { profile, username } = this.ctx
        const prefilledPassword = await this.ctx.passwordStorage.loadPassword(profile, username)
        const modal = this.ctx.modals.open<PromptModalProps, PromptResult|null>(PromptModal, {
            prompt: `Password for ${username}@${profile.options.host}`,
            password: true,
            showRememberCheckbox: true,
            value: prefilledPassword ?? undefined,
        })

        try {
            const promptResult = await modal.result.catch(() => null)
            this.ctx.assertNotDestroyed()
            if (!promptResult) {
                return null
            }
            if (promptResult.remember) {
                this.ctx.rememberPassword(promptResult.value)
            }
            this.lastPassword = promptResult.value
            const result = await this.client.authenticateWithPassword(username, promptResult.value)
            if (result instanceof russh.AuthenticatedSSHClient) {
                return result
            }
            this.updatePlan(result)
        } catch {
            // Even from assertNotDestroyed(): run() checks again before the next method
        }
        return null
    }

    private async tryPublicKey (name: string, contents: Uint8Array): Promise<russh.AuthenticatedSSHClient|null> {
        try {
            const key = await this.ctx.loadPrivateKey(name, contents)
            this.ctx.emitServiceMessage(`Trying private key: ${name}`)
            const result = await this.client.authenticateWithKeyPair(this.ctx.username, key, null)
            if (result instanceof russh.AuthenticatedSSHClient) {
                return result
            }
            this.updatePlan(result)
        } catch (e) {
            this.ctx.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to load private key ${name}: ${e}`)
        }
        return null
    }

    private async tryAgent (method: AuthMethod & { type: 'agent' }): Promise<russh.AuthenticatedSSHClient|null> {
        try {
            const result = method.publicKey
                ? await this.client.authenticateWithAgentIdentity(this.ctx.username, method, method.publicKey)
                : await this.client.authenticateWithAgent(this.ctx.username, method)
            if (result instanceof russh.AuthenticatedSSHClient) {
                return result
            }
            this.updatePlan(result)
        } catch (e) {
            const identitySuffix = method.publicKey ? ` with identity ${method.publicKey.fingerprint()}` : ''
            this.ctx.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to authenticate using agent${identitySuffix}: ${e}`)
        }
        return null
    }

    private async tryKeyboardInteractive (method: AuthMethod & { type: 'keyboard-interactive' }): Promise<russh.AuthenticatedSSHClient|null> {
        let state: russh.AuthenticatedSSHClient|russh.KeyboardInteractiveAuthenticationState = await this.client.startKeyboardInteractiveAuthentication(this.ctx.username)

        while (true) {
            if (!this.ctx.isDisconnected()) {
                this.ctx.assertNotDestroyed()
            }
            if (state.state === 'failure') {
                this.updatePlan(state)
                return null
            }

            const responses = await this.answerRound(state, method)
            if (!responses) {
                return null
            }

            state = await this.client.continueKeyboardInteractiveAuthentication(responses)

            if (state instanceof russh.AuthenticatedSSHClient) {
                return state
            }
        }
    }

    /** Answers one round of prompts from rules and the saved password, or asks; null once the user rejects it */
    private async answerRound (
        state: russh.KeyboardInteractiveAuthenticationState & { state: 'infoRequest' },
        method: AuthMethod & { type: 'keyboard-interactive' },
    ): Promise<string[]|null> {
        const prompts = state.prompts()
        // OpenSSH can send a k-i request without prompts
        // just respond ok to it
        if (prompts.length === 0) {
            return []
        }
        const prompt = new KeyboardInteractivePrompt(
            state.name,
            state.instructions,
            state.prompts(),
        )

        const target = targetForProfile(this.ctx.profile, this.ctx.username)
        const plan = await planKeyboardInteractiveAnswers(
            prompt.prompts.map((p, i) => ({ prompt: p.prompt, echo: p.echo, isPassword: prompt.isAPasswordPrompt(i) })),
            {
                findRule: text => this.verification.find(text, 'keyboard-interactive', target),
                answer: rule => this.ctx.secondaryVerification.answer(rule, target),
                savedPassword: method.savedPassword ?? null,
                passwordAnswered: this.passwordAnsweredAutomatically,
            },
        )
        plan.responses.forEach((r, i) => { prompt.responses[i] = r })

        if (plan.automatic) {
            prompt.prompts.forEach((p, i) => {
                const source = plan.sources[i]!
                let how: string
                if (source.kind === 'rule') {
                    this.verification.markFired(source.rule)
                    how = this.ctx.translate.instant(_('(answered by the rule "{rule}")'), { rule: this.ctx.secondaryVerification.displayName(source.rule) })
                } else {
                    this.passwordAnsweredAutomatically = true
                    how = this.ctx.translate.instant(method.typedPassword ? _('(the password sent above)') : _('(saved password)'))
                }
                this.ctx.emitServiceMessage(`${sanitizeServerText(p.prompt.trim())} ${how}`)
            })
            return [...plan.responses]
        }

        this.ctx.emitKeyboardInteractivePrompt(prompt)

        // Nobody answers once the session is destroyed. `complete` also fires if it already is.
        const destroySubscription = this.ctx.willDestroy$.subscribe({ complete: () => prompt.reject() })
        let responses: string[]
        try {
            responses = await prompt.promise
        } catch {
            return null
        } finally {
            destroySubscription.unsubscribe()
        }
        // The panel may have sat open past a code's period
        return refreshPrefilledCodes(plan, responses)
    }
}
