import { Injectable, Injector, NewTabParameters, NotificationsService, PartialProfile, TranslateService, QuickConnectProfileProvider, ProfilesService, ConfigService, _ } from 'tabby-core'
import { SSHProfileSettings } from './components/sshProfileSettings.component'
import { SSHTabComponent } from './components/sshTab.component'
import { VerificationTarget, VerificationTargetProvider, baseVerificationTarget, registerVerificationTargetProvider } from 'tabby-terminal'
import { PasswordStorageService, sshOtpVaultKey } from './services/passwordStorage.service'
import { SSHTunnelSessionsService } from './services/sshTunnelSessions.service'
import { SSHAlgorithmType, SSHProfile } from './api'
import { SSHProfileImporter } from './api/importer'
import { defaultAlgorithms } from './algorithms'
import { migrateStoredAlgorithmLists } from './algorithmPreferences'

/** The SSH profile provider: built-in and imported profiles, quick connect, and how SSH profiles launch. */
@Injectable({ providedIn: 'root' })
export class SSHProfilesService extends QuickConnectProfileProvider<SSHProfile> implements VerificationTargetProvider {
    id = 'ssh'
    name = 'SSH'
    newProfileTitle = _('New SSH Connection')
    settingsComponent = SSHProfileSettings
    configDefaults = {
        options: {
            host: '',
            port: 22,
            user: 'root',
            auth: null,
            password: null,
            privateKeys: [],
            agentPublicKey: null,
            agentIdentitiesOnly: false,
            keepaliveInterval: 5000,
            keepaliveCountMax: 10,
            readyTimeout: null,
            x11: false,
            skipBanner: false,
            jumpHost: null,
            agentForward: false,
            warnOnClose: null,
            algorithms: {
                hmac: [] as string[],
                kex: [] as string[],
                cipher: [] as string[],
                serverHostKey: [] as string[],
                compression: [] as string[],
            },
            proxyCommand: null,
            forwardedPorts: [],
            scripts: [],
            socksProxyHost: null,
            socksProxyPort: null,
            socksProxyUser: null,
            httpProxyHost: null,
            httpProxyPort: null,
            reuseSession: true,
            proxyOnly: false,
            input: { backspace: 'backspace' },
            cwd: null,
            remoteCommand: null,
            sftpServerCommand: null,
            rememberCwd: false,
            term: 'xterm-256color',
            mosh: false,
            moshServer: null,
            moshClient: null,
        },
        clearServiceMessagesOnConnect: true,
    }

    constructor (
        private passwordStorage: PasswordStorageService,
        private translate: TranslateService,
        private injector: Injector,
        config: ConfigService,
    ) {
        super()
        registerVerificationTargetProvider(this.id, this)
        for (const k of Object.values(SSHAlgorithmType)) {
            // In preference order: russh negotiates in the order of these lists
            this.configDefaults.options.algorithms[k] = [...defaultAlgorithms[k]]
        }
        // Older versions saved their default lists (once sorted alphabetically) into every
        // profile that was connected; move the ones still holding one to the current default
        config.ready$.subscribe(() => {
            if (migrateStoredAlgorithmLists(config.store)) {
                config.save()
            }
        })
    }

    /** The template profile plus everything the {@link SSHProfileImporter}s return. */
    async getBuiltinProfiles (): Promise<PartialProfile<SSHProfile>[]> {
        const importers = this.injector.getAll(SSHProfileImporter)
        let imported: PartialProfile<SSHProfile>[] = []
        for (const importer of importers) {
            try {
                imported = imported.concat(await importer.getProfiles())
            } catch (e) {
                console.warn('Could not import SSH profiles:', e)
            }
        }
        return [
            {
                id: `ssh:template`,
                type: 'ssh',
                name: this.translate.instant('SSH Connection'),
                icon: 'nf nf-fa-desktop',
                options: {
                    host: '',
                    port: 22,
                    user: 'root',
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
            ...imported.map(p => ({
                ...p,
                isBuiltin: true,
            })),
        ]
    }

    /** Opens the profile in an `SSHTabComponent`. */
    async getNewTabParameters (profile: SSHProfile): Promise<NewTabParameters<SSHTabComponent>> {
        return {
            type: SSHTabComponent,
            inputs: { profile },
        }
    }

    async launchWithoutTab (profile: SSHProfile): Promise<boolean> {
        if (!profile.options.proxyOnly) {
            return false
        }
        void this.injector.get(SSHTunnelSessionsService).start(profile)
        return true
    }

    getRunningProfileIds (): string[] {
        return this.injector.get(SSHTunnelSessionsService).sessions.flatMap(x => x.profile.id ? [x.profile.id] : [])
    }

    getStartupDependencies (profile: SSHProfile): string[] {
        return profile.options?.jumpHost ? [profile.options.jumpHost] : []
    }

    /** `user@host:port`, without the user when the profile has none. */
    getSuggestedName (profile: SSHProfile): string {
        // No user: the app asks for one on connecting
        const user = profile.options.user ? `${profile.options.user}@` : ''
        return `${user}${profile.options.host}:${profile.options.port}`
    }

    /** The host name. */
    getDescription (profile: PartialProfile<SSHProfile>): string {
        return profile.options?.host ?? ''
    }

    async getConnectionSummary (profile: SSHProfile): Promise<string[]> {
        const o = profile.options
        const lines: string[] = []
        if (o.host) {
            lines.push(`${o.user}@${o.host.includes(':') ? `[${o.host}]` : o.host}:${o.port ?? 22}`)
        } else {
            lines.push(this.translate.instant(_('User {user}, port {port}'), { user: o.user, port: o.port ?? 22 }))
        }
        if (o.proxyCommand) {
            lines.push(this.translate.instant(_('Through the proxy command {command}'), { command: o.proxyCommand }))
        } else if (o.jumpHost) {
            const jump = (await this.injector.get(ProfilesService).getProfiles()).find(x => x.id === o.jumpHost)
            lines.push(this.translate.instant(_('Through the jump host {name}'), { name: jump?.name ?? o.jumpHost }))
        } else if (o.socksProxyHost) {
            lines.push(this.translate.instant(_('Through the SOCKS proxy {host}:{port}'), { host: o.socksProxyHost, port: o.socksProxyPort ?? '' }))
        } else if (o.httpProxyHost) {
            lines.push(this.translate.instant(_('Through the HTTP proxy {host}:{port}'), { host: o.httpProxyHost, port: o.httpProxyPort ?? '' }))
        }
        return lines
    }

    getVerificationTarget (profile: SSHProfile, user?: string|null): VerificationTarget {
        const target = baseVerificationTarget(profile, user)
        // the profile's own user, as its settings save the secret: the login's may be a resolved `$VAR`
        return { ...target, connectionKey: target.host ? sshOtpVaultKey(profile) : null }
    }

    /** Removes the password stored for the profile. */
    deleteProfile (profile: SSHProfile): void {
        this.passwordStorage.deletePassword(profile).catch(error => {
            this.injector.get(NotificationsService).error(
                this.translate.instant(_('Could not remove the saved password')), String(error?.message ?? error))
        })
    }

    /** Parses `[user@]host[:port]`; IPv6 addresses need brackets to carry a port. */
    quickConnect (query: string): PartialProfile<SSHProfile> {
        let user: string|undefined = undefined
        let host = query
        let port = 22
        if (host.includes('@')) {
            const parts = host.split(/@/g)
            host = parts[parts.length - 1]
            user = parts.slice(0, parts.length - 1).join('@')
        }
        if (host.includes('[')) {
            port = parseInt(host.split(']')[1].substring(1))
            host = host.split(']')[0].substring(1)
        } else if (host.includes(':')) {
            port = parseInt(host.split(/:/g)[1])
            host = host.split(':')[0]
        }

        return {
            name: query,
            type: 'ssh',
            options: {
                host,
                user,
                port,
            },
        }
    }

    /** The reverse of {@link quickConnect}, leaving out the default user `root` and port 22. */
    intoQuickConnectString (profile: SSHProfile): string|null {
        let s = profile.options.host
        if (profile.options.user !== 'root') {
            s = `${profile.options.user}@${s}`
        }
        if (profile.options.port !== 22) {
            s = `${s}:${profile.options.port}`
        }
        return s
    }
}
