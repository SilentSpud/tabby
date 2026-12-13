import { Backend, ConfigService, Platform } from 'tabby-core'
import * as russh from '../russh'

const WINDOWS_OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'

export interface AgentSpecContext {
    platform: Platform
    config: ConfigService
    backend: Backend
    getEnvironment: () => Promise<Record<string, string>>
    /** Why no agent could be found */
    report: (message: string) => void
}

/** Where the local SSH agent listens, from the settings and the environment */
export async function resolveAgentSpec (ctx: AgentSpecContext): Promise<russh.AgentConnectionSpec|null> {
    const { config, backend } = ctx
    if (ctx.platform === Platform.Windows) {
        if (config.store.ssh.agentType === 'auto') {
            let pipeExists = false
            try {
                await backend.fs.stat(WINDOWS_OPENSSH_AGENT_PIPE)
                pipeExists = true
            } catch (e) {
                // A pipe with all instances busy exists too (EBUSY / ERROR_PIPE_BUSY)
                if (e.code === 'EBUSY' || e.kind === 'busy' || /EBUSY|pipe.*busy|os error 231/i.test(String(e.message ?? e))) {
                    pipeExists = true
                }
            }

            if (pipeExists) {
                return { kind: 'named-pipe', path: WINDOWS_OPENSSH_AGENT_PIPE }
            } else if (russh.isPageantRunning()) {
                return { kind: 'pageant' }
            }
            ctx.report('Agent auth selected, but no running Agent process is found')
            return null
        } else if (config.store.ssh.agentType === 'pageant') {
            return { kind: 'pageant' }
        }
        return { kind: 'named-pipe', path: config.store.ssh.agentPath || WINDOWS_OPENSSH_AGENT_PIPE }
    }

    const configuredPath = (config.store.ssh.agentPath ?? '').trim()
    const envPath = ((await ctx.getEnvironment()).SSH_AUTH_SOCK ?? '').trim()
    const agentSocketPath = configuredPath || envPath

    if (!agentSocketPath) {
        ctx.report('Agent auth selected, but SSH_AUTH_SOCK is not set')
        return null
    }

    // Skip filesystem checks for abstract namespace sockets.
    if (!agentSocketPath.startsWith('@')) {
        try {
            const stat = await backend.fs.stat(agentSocketPath)
            // FileStat has no socket flag; a socket is neither a file nor a directory
            if (stat.isFile || stat.isDirectory) {
                ctx.report(`Agent socket path is not a Unix socket: ${agentSocketPath}`)
                return null
            }
        } catch (e) {
            ctx.report(`Could not access agent socket ${agentSocketPath}: ${e}`)
            return null
        }
    }

    return { kind: 'unix-socket', path: agentSocketPath }
}
