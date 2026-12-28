import { _, Injectable, Injector, PartialProfile, ProfileStart, ProfileStartupError, ProfileStartupService, ProfilesService, TranslateService } from 'tabby-core'
import * as russh from '../russh'
import { SSHProfile } from '../api'
import { SSHSession } from '../session/ssh'

export interface PrepareSessionOptions {
    /** Whether an open connection may be reused (when the profile allows it) */
    multiplex: boolean
    /** Sets up the jump host's session and starts it */
    connectJumpHost: (profile: SSHProfile, multiplex: boolean) => Promise<SSHSession>
    /** Called when the jump host refuses to forward to the target, before the error is thrown */
    onJumpChannelError?: (error: unknown, jumpProfile: SSHProfile) => void
    /** Called before waiting for another session's start of the jump host */
    onWaitingForJumpHost?: (jumpProfile: SSHProfile) => void
}

/** How long a session waits for its jump host's session to connect and log in */
export const JUMP_HOST_WAIT_TIMEOUT = 120000

export interface PreparedSession {
    session: SSHSession
    /** An open connection taken from the multiplexer, rather than a new one to start */
    reused: boolean
}

/** Shares one SSH connection between sessions to the same target. */
@Injectable({ providedIn: 'root' })
export class SSHMultiplexerService {
    private sessions = new Map<string, SSHSession>()
    private starts = new WeakMap<SSHSession, ProfileStart>()

    constructor (
        private profilesService: ProfilesService,
        private startup: ProfileStartupService,
        private translate: TranslateService,
    ) { }

    /** Offers `session` for reuse until it is destroyed; ignored if it is not reusable. */
    async addSession (session: SSHSession): Promise<void> {
        const state = { destroyed: false }
        let key: string|null = null
        const forget = () => {
            state.destroyed = true
            if (key && this.sessions.get(key) === session) {
                this.sessions.delete(key)
            }
        }
        // Observe destruction before resolving a possibly asynchronous jump-host key. `complete` also
        // fires for a session destroyed already, whose `next` has gone by.
        const subscription = session.willDestroy$.subscribe({ next: forget, complete: forget })
        try {
            key = await this.getMultiplexerKey(session.profile)
        } catch (error) {
            subscription.unsubscribe()
            throw error
        }
        if (state.destroyed || !session.isReusable) {
            subscription.unsubscribe()
            return
        }
        this.sessions.set(key, session)
    }

    /**
     * A reusable connection to `profile`, or a new one, not started yet, with its channel through
     * the jump host open. Shared by SSH tabs and tunnels-only connections
     */
    async prepareSession (injector: Injector, profile: SSHProfile, options: PrepareSessionOptions): Promise<PreparedSession> {
        const existing = await this.getSession(profile)
        if (options.multiplex && existing && profile.options.reuseSession) {
            return { session: existing, reused: true }
        }
        const session = new SSHSession(injector, profile)
        if (profile.id) {
            // Sessions jumping through this profile wait for this one rather than open their own
            const start = this.startup.begin(profile.id)
            this.starts.set(session, start)
            const closed = () => start.fail(new Error(this.translate.instant(_('The connection was closed'))))
            session.willDestroy$.subscribe({ next: closed, complete: closed })
        }
        try {
            await this.connectThroughJumpHost(session, profile, options)
        } catch (error) {
            this.starts.get(session)?.fail(error)
            throw error
        }
        return { session, reused: false }
    }

    /** Starts a session from prepareSession() and offers it for reuse, then lets those waiting for it go on */
    async startSession (session: SSHSession): Promise<void> {
        const start = this.starts.get(session)
        try {
            await session.start()
        } catch (error) {
            start?.fail(error)
            throw error
        }
        await this.addSession(session).catch(() => null)
        start?.done()
    }

    private async connectThroughJumpHost (session: SSHSession, profile: SSHProfile, options: PrepareSessionOptions): Promise<void> {
        if (!profile.options.jumpHost) {
            return
        }
        const profiles = await this.profilesService.getProfiles()
        const jumpConnection = profiles.find(x => x.id === profile.options.jumpHost)
        if (!jumpConnection) {
            throw new Error(`${profile.options.host}: jump host "${profile.options.jumpHost}" not found in your config`)
        }
        const jumpProfile = this.profilesService.getConfigProxyForProfile<SSHProfile>(jumpConnection)
        this.checkJumpChain(profile, profiles)
        if (this.startup.isPending(jumpProfile.id)) {
            options.onWaitingForJumpHost?.(jumpProfile)
            try {
                await this.startup.waitFor(jumpProfile.id, JUMP_HOST_WAIT_TIMEOUT)
            } catch (error) {
                if (error instanceof ProfileStartupError && error.reason === 'timeout') {
                    throw new Error(this.translate.instant(_('Gave up waiting for the jump host {name} after {seconds} seconds'), {
                        name: jumpProfile.name, seconds: JUMP_HOST_WAIT_TIMEOUT / 1000,
                    }), { cause: error })
                }
                throw new Error(this.translate.instant(_('The jump host {name} did not connect: {error}'), {
                    name: jumpProfile.name, error: error?.message ?? String(error),
                }), { cause: error })
            }
        }
        // The non-multiplexed retry must not pick the same (possibly dead) jump connection from the cache again
        const jumpSession = await options.connectJumpHost(jumpProfile, options.multiplex)

        jumpSession.ref()
        session.willDestroy$.subscribe(() => jumpSession.unref())
        jumpSession.willDestroy$.subscribe(() => {
            if (session.open) {
                void session.destroy()
            }
        })

        try {
            if (!(jumpSession.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Jump session is not authenticated yet somehow')
            }
            try {
                session.jumpChannel = await jumpSession.ssh.openTCPForwardChannel({
                    addressToConnectTo: profile.options.host,
                    portToConnectTo: profile.options.port ?? 22,
                    originatorAddress: '127.0.0.1',
                    originatorPort: 0,
                })
            } catch (error) {
                options.onJumpChannelError?.(error, jumpProfile)
                throw error
            }
        } catch (error) {
            // Drops this session's reference on the jump connection, which would otherwise stay open
            void session.destroy()
            throw error
        }
    }

    /** Throws when the jump hosts lead back to a profile already on the way, which would wait forever */
    private checkJumpChain (profile: SSHProfile, profiles: PartialProfile<SSHProfile>[]): void {
        const chain: PartialProfile<SSHProfile>[] = [profile]
        let current: PartialProfile<SSHProfile> = profile
        while (current.options?.jumpHost) {
            const next = profiles.find(x => x.id === current.options?.jumpHost)
            if (!next) {
                return
            }
            const full = this.profilesService.getConfigProxyForProfile<SSHProfile>(next)
            const loops = chain.some(x => x.id === full.id)
            chain.push(full)
            if (loops) {
                throw new Error(this.translate.instant(_('The jump hosts go round in a loop: {chain}'), {
                    chain: chain.map(x => x.name).join(' → '),
                }))
            }
            current = full
        }
    }

    /** The open connection that matches the profile's target and route, or null. */
    async getSession (profile: PartialProfile<SSHProfile>): Promise<SSHSession|null> {
        const fullProfile = this.profilesService.getConfigProxyForProfile(profile)
        const key = await this.getMultiplexerKey(fullProfile)
        const session = this.sessions.get(key)
        if (session && !session.isReusable) {
            this.sessions.delete(key)
            return null
        }
        return session ?? null
    }

    private async getMultiplexerKey (profile: SSHProfile, seen = new Set<string>()): Promise<string> {
        let key = `${profile.options.host}:${profile.options.port}:${profile.options.user}:${profile.options.proxyCommand}:${profile.options.socksProxyHost}:${profile.options.socksProxyPort}:${profile.options.httpProxyHost}:${profile.options.httpProxyPort}:${profile.options.sftpServerCommand ?? ''}`
        // A strict profile must not reuse a connection authenticated with another agent key
        key += `:${profile.options.agentPublicKey ?? ''}:${!!profile.options.agentIdentitiesOnly}`
        // A loop of jump hosts would recurse forever; prepareSession() reports it
        if (profile.options.jumpHost && !seen.has(profile.options.jumpHost)) {
            seen.add(profile.options.jumpHost)
            const jumpConnection = (await this.profilesService.getProfiles()).find(x => x.id === profile.options.jumpHost)
            if (!jumpConnection) {
                return key
            }
            const jumpProfile = this.profilesService.getConfigProxyForProfile<SSHProfile>(jumpConnection)
            key += '$' + await this.getMultiplexerKey(jumpProfile, seen)
        }
        return key
    }
}
