import { Injectable, Injector, PartialProfile, ProfilesService } from 'tabby-core'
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
}

export interface PreparedSession {
    session: SSHSession
    /** An open connection taken from the multiplexer, rather than a new one to start */
    reused: boolean
}

@Injectable({ providedIn: 'root' })
export class SSHMultiplexerService {
    private sessions = new Map<string, SSHSession>()

    constructor (
        private profilesService: ProfilesService,
    ) { }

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
        if (!profile.options.jumpHost) {
            return { session, reused: false }
        }
        const jumpConnection = (await this.profilesService.getProfiles()).find(x => x.id === profile.options.jumpHost)
        if (!jumpConnection) {
            throw new Error(`${profile.options.host}: jump host "${profile.options.jumpHost}" not found in your config`)
        }
        const jumpProfile = this.profilesService.getConfigProxyForProfile<SSHProfile>(jumpConnection)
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
        return { session, reused: false }
    }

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

    private async getMultiplexerKey (profile: SSHProfile) {
        let key = `${profile.options.host}:${profile.options.port}:${profile.options.user}:${profile.options.proxyCommand}:${profile.options.socksProxyHost}:${profile.options.socksProxyPort}:${profile.options.httpProxyHost}:${profile.options.httpProxyPort}:${profile.options.sftpServerCommand ?? ''}`
        // A strict profile must not reuse a connection authenticated with another agent key
        key += `:${profile.options.agentPublicKey ?? ''}:${!!profile.options.agentIdentitiesOnly}`
        if (profile.options.jumpHost) {
            const jumpConnection = (await this.profilesService.getProfiles()).find(x => x.id === profile.options.jumpHost)
            if (!jumpConnection) {
                return key
            }
            const jumpProfile = this.profilesService.getConfigProxyForProfile<SSHProfile>(jumpConnection)
            key += '$' + await this.getMultiplexerKey(jumpProfile)
        }
        return key
    }
}
