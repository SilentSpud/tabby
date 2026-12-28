import { Observable, Subject } from 'rxjs'
import { _, Injectable, Injector, ModalService, NotificationsService, PlatformService, ProfileReconnectService, TranslateService } from 'tabby-core'
import { SSHProfile } from '../api'
import { SSHSession } from '../session/ssh'
import { KeyboardInteractiveAuthModal, KeyboardInteractiveAuthModalProps } from '../components/keyboardInteractiveAuthModal.component'
import { SSHMultiplexerService } from './sshMultiplexer.service'

/** Stage of a tunnels-only connection; an ended one is removed from the list. */
export type SSHTunnelSessionState = 'connecting'|'connected'

/** A tunnels-only connection ({@link SSHProfileOptions.proxyOnly}): no shell and no tab */
export interface SSHTunnelSession {
    readonly profile: SSHProfile
    readonly state: SSHTunnelSessionState
    /** Set once connected */
    readonly ssh: SSHSession|null
    /** When it connected, in ms since the epoch */
    readonly connectedAt: number|null
}

interface Entry {
    profile: SSHProfile
    state: SSHTunnelSessionState
    ssh: SSHSession|null
    connectedAt: number|null
    /** Set by stop(), so the end of the connection is not reported as a drop */
    stopping: boolean
}

/** Runs and lists the tunnels-only SSH connections, which have no tab to own them */
@Injectable({ providedIn: 'root' })
export class SSHTunnelSessionsService {
    private entries: Entry[] = []
    private changed = new Subject<void>()

    /** Fires when a connection starts, connects or ends */
    get changed$ (): Observable<void> { return this.changed }

    /** The connecting and connected tunnel-only connections. */
    get sessions (): readonly SSHTunnelSession[] {
        return this.entries
    }

    constructor (
        private injector: Injector,
        private multiplexer: SSHMultiplexerService,
        private modals: ModalService,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private translate: TranslateService,
        reconnect: ProfileReconnectService,
    ) {
        this.changed.subscribe(() => reconnect.notifyRunningChanged())
    }

    /** The tunnel-only connection of a profile, or null. */
    forProfile (profileId: string|undefined): SSHTunnelSession|null {
        return profileId ? this.entries.find(x => x.profile.id === profileId) ?? null : null
    }

    /** Connects `profile`, or leaves it be when it is already connecting or connected */
    async start (profile: SSHProfile): Promise<void> {
        const existing = this.entries.find(x => x.profile.id && x.profile.id === profile.id)
        if (existing) {
            if (existing.state === 'connected') {
                this.notifications.info(this.translate.instant(_('{name} is already connected'), { name: profile.name }))
            }
            return
        }
        const entry: Entry = { profile, state: 'connecting', ssh: null, connectedAt: null, stopping: false }
        this.entries = [...this.entries, entry]
        this.changed.next()
        let session: SSHSession
        try {
            session = await this.connect(profile, false)
        } catch (error) {
            this.forget(entry)
            if (!entry.stopping) {
                this.notifications.error(this.translate.instant(_('Could not connect to {name}'), { name: profile.name }), error?.message ?? String(error))
            }
            return
        }
        if (entry.stopping) {
            void session.destroy()
            return
        }
        // This connection's own reference: jumped-to connections add theirs
        session.ref()
        entry.ssh = session
        entry.state = 'connected'
        entry.connectedAt = Date.now()
        session.willDestroy$.subscribe(() => {
            this.forget(entry)
            if (!entry.stopping) {
                this.notifications.info(this.translate.instant(_('{name} disconnected'), { name: profile.name }))
            }
        })
        this.changed.next()
    }

    /** Disconnects, after asking when other connections go through this one */
    async stop (profileId: string): Promise<void> {
        const entry = this.entries.find(x => x.profile.id === profileId)
        if (!entry) {
            return
        }
        const ssh = entry.ssh
        if (ssh && !ssh.isUsedOnlyBy(1)) {
            const result = await this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant(_('Other connections go through {name}. Disconnect them too?'), { name: entry.profile.name }),
                buttons: [this.translate.instant(_('Disconnect')), this.translate.instant(_('Cancel'))],
                defaultId: 0,
                cancelId: 1,
            })
            if (result.response !== 0) {
                return
            }
        }
        entry.stopping = true
        if (ssh) {
            await ssh.destroy()
        }
        this.forget(entry)
    }

    /** Jump hosts may reuse a multiplexed connection, the top-level one never does: stop() must own it */
    private async connect (profile: SSHProfile, multiplex: boolean): Promise<SSHSession> {
        const { session, reused } = await this.multiplexer.prepareSession(this.injector, profile, {
            multiplex,
            connectJumpHost: jumpProfile => this.connect(jumpProfile, true),
        })
        if (reused) {
            return session
        }
        session.keyboardInteractivePrompt$.subscribe(prompt => {
            const modal = this.modals.open<KeyboardInteractiveAuthModalProps, void>(KeyboardInteractiveAuthModal, { profile, prompt }, { backdrop: 'static' })
            modal.result.catch(() => prompt.reject())
            // A connection that ends mid-prompt rejects it: the modal must not outlive it
            prompt.promise.catch(() => null).finally(() => {
                if (!modal.closed) {
                    modal.close()
                }
            })
        })
        try {
            // Also offers it to the tabs that jump through this host
            await this.multiplexer.startSession(session)
        } catch (error) {
            void session.destroy()
            throw error
        }
        return session
    }

    private forget (entry: Entry): void {
        if (this.entries.includes(entry)) {
            this.entries = this.entries.filter(x => x !== entry)
            this.changed.next()
        }
    }
}
