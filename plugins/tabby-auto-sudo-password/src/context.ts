import type { Backend } from 'tabby-core'
import type { SSHProfile } from 'tabby-ssh'
import type { ChildProcess } from 'tabby-local'
import { NestingTracker, isMultiplexerProcess, isPlainSudoInvocation, isRemoteProcess, isSudoProcess } from './commandLine'
import { SudoTarget, localHostId, sshHostId } from './target'

/** Where the sudo prompts of one session come from */
export interface SudoSessionContext {
    /** Whether {@link resolve} needs the command lines the user submits (and the output) */
    readonly tracksCommandLines: boolean

    /**
     * The account and host a sudo prompt asks for. `promptUser` is the user named in the prompt
     * (empty when the prompt names none); `altScreen` when it was on the alternate screen, which
     * the profile allows. Null when that isn't certain: the password is then neither offered nor saved.
     */
    resolve (promptUser: string, commands: NestingTracker, altScreen?: boolean): Promise<SudoTarget|null>

    /** A password saved for exactly this target by other means (the SSH login password) */
    fallbackPassword? (target: SudoTarget): Promise<string|null>
}

export interface SSHPasswordSource {
    loadPassword (profile: SSHProfile, username?: string, options?: { exact?: boolean }): Promise<string|null>
}

/**
 * An SSH session: the host is the profile's. The prompt is trusted only when the command line
 * just submitted ran sudo itself, and no session on another host (nested ssh, a container shell,
 * a multiplexer) was entered and not seen to end. A prompt without a user name is for the user
 * logged in over SSH. On the alternate screen, where the profile allows it, a multiplexer is the
 * one session that may have been entered.
 */
export class SSHSudoContext implements SudoSessionContext {
    readonly tracksCommandLines = true

    constructor (
        private profile: SSHProfile,
        private passwords: SSHPasswordSource,
        private loginUser: () => string|null|undefined = () => null,
    ) { }

    async resolve (promptUser: string, commands: NestingTracker, altScreen = false): Promise<SudoTarget|null> {
        if (!(altScreen ? commands.altScreenRunsHere() : commands.sudoRunsHere()) || !this.profile.options.host) {
            return null
        }
        const user = promptUser || this.loginUser() || this.profile.options.user
        if (!user) {
            return null
        }
        return { user, host: sshHostId(this.profile.options.host, this.profile.options.port) }
    }

    /** The SSH login password saved for this user on this very host and port (never a host-less one) */
    async fallbackPassword (target: SudoTarget): Promise<string|null> {
        return this.passwords.loadPassword(this.profile, target.user, { exact: true })
    }
}

export interface LocalProcessSource {
    getChildProcesses (): Promise<ChildProcess[]>
}

/**
 * A local shell: the host is this machine. The prompt is trusted only when the shell's own child
 * is sudo, with readable arguments that don't start a shell or a remote command, and no other
 * child could connect the terminal elsewhere (ssh, a container, a multiplexer, another shell).
 * A prompt without a user name is for the user Tabby runs as. On the alternate screen, where the
 * profile allows it, every child must be a multiplexer's client.
 */
export class LocalSudoContext implements SudoSessionContext {
    readonly tracksCommandLines = false
    private system: Promise<{ hostname: string, user: string }|null>|null = null

    constructor (
        private session: LocalProcessSource,
        private backend: Pick<Backend, 'system'>,
    ) { }

    async resolve (promptUser: string, _commands?: NestingTracker, altScreen = false): Promise<SudoTarget|null> {
        let children: ChildProcess[]
        try {
            children = await this.session.getChildProcesses()
        } catch {
            return null
        }
        if (altScreen) {
            // sudo runs under the multiplexer's server, not this shell: only the client is seen
            if (!children.length || !children.every(p => isMultiplexerProcess(p.command))) {
                return null
            }
        } else {
            const sudo = children.filter(p => isSudoProcess(p.command))
            if (sudo.length !== 1 || !isPlainSudoInvocation(sudo[0].arguments ?? [])) {
                return null
            }
            if (children.some(p => p !== sudo[0] && isRemoteProcess(p.command))) {
                return null
            }
        }
        const system = await this.getSystem()
        const user = promptUser || system?.user
        if (!system?.hostname || !user) {
            return null
        }
        return { user, host: localHostId(system.hostname) }
    }

    private getSystem (): Promise<{ hostname: string, user: string }|null> {
        this.system ??= Promise.all([this.backend.system.osInfo(), this.backend.system.envVars()]).then(
            ([os, env]) => ({ hostname: os.hostname, user: env.USER || env.LOGNAME || '' }),
            () => null,
        )
        return this.system
    }
}
